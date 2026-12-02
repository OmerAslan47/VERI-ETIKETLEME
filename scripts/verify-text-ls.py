"""Real-reader check of the text editor's Label Studio export (run by hand, not by npm test).

Needs label-studio-sdk (tested with 2.1.2; `py -3.12 -m pip install label-studio-sdk==2.1.2`).
Usage: py -3.12 scripts/verify-text-ls.py <exported-folder>

Checks:
  1. parses labelstudio-config.xml with Label Studio's LabelInterface and validates it;
  2. validates every annotation and prediction in labelstudio.json with validate_prediction;
  3. verifies every span result's value.text equals Python's Unicode code point slice text[start:end];
  4. verifies every relation result references existing span ids in the same result list and valid direction/labels;
  5. converts labelstudio.json through Label Studio's Converter (JSON_MIN) without errors;
  6. proves deliberately broken copies (unknown label, wrong type, wrong to_name, shifted offset, dangling relation) are caught.
Exit code 0 = every check passed.
"""
import copy
import json
import os
import shutil
import sys
import tempfile
import xml.etree.ElementTree as ET
from label_studio_sdk.converter import Converter
from label_studio_sdk.label_interface import LabelInterface

if len(sys.argv) < 2:
    print('Usage: py -3.12 scripts/verify-text-ls.py <exported-folder>', file=sys.stderr)
    sys.exit(2)

out_dir = sys.argv[1]
passed = 0
failures = []


def check(ok, what):
    global passed
    print(('ok   ' if ok else 'FAIL ') + what)
    if ok:
        passed += 1
    else:
        failures.append(what)


def check_slices_and_relations(task_text, result_list, valid_rel_labels):
    errs = []
    span_ids = set()
    for idx, item in enumerate(result_list):
        if item.get('type') == 'labels':
            sid = item.get('id')
            if isinstance(sid, str) and sid:
                span_ids.add(sid)
            val = item.get('value', {})
            s, e, txt = val.get('start'), val.get('end'), val.get('text')
            if not (isinstance(s, int) and isinstance(e, int) and 0 <= s < e <= len(task_text)):
                errs.append(f'result[{idx}]: invalid offsets {s}..{e} for len {len(task_text)}')
            elif task_text[s:e] != txt:
                errs.append(f'result[{idx}]: slice {task_text[s:e]!r} != value.text {txt!r}')
    for idx, item in enumerate(result_list):
        if item.get('type') == 'relation':
            f_id, t_id = item.get('from_id'), item.get('to_id')
            if f_id not in span_ids or t_id not in span_ids or f_id == t_id:
                errs.append(f'result[{idx}]: invalid relation endpoints {f_id!r} -> {t_id!r}')
            if item.get('direction') not in ('right', 'left', 'bi'):
                errs.append(f'result[{idx}]: invalid direction {item.get("direction")!r}')
            for lbl in item.get('labels', []):
                if valid_rel_labels and lbl not in valid_rel_labels:
                    errs.append(f'result[{idx}]: unknown relation label {lbl!r}')
    return errs


config_path = os.path.join(out_dir, 'labelstudio-config.xml')
tasks_path = os.path.join(out_dir, 'labelstudio.json')
check(os.path.isfile(config_path), 'labelstudio-config.xml exists')
check(os.path.isfile(tasks_path), 'labelstudio.json exists')
if failures:
    sys.exit(1)

config = open(config_path, encoding='utf8').read()
tasks = json.load(open(tasks_path, encoding='utf8'))

li = LabelInterface(config)
li.validate()
check(isinstance(tasks, list) and len(tasks) > 0, f'loaded {len(tasks)} task(s)')
check('text' in li._objects, f'config objects include text: {sorted(li._objects)}')

root = ET.fromstring(config)
valid_rel_labels = {el.attrib['value'] for el in root.findall('.//Relations/Relation') if 'value' in el.attrib}

span_count = 0
rel_count = 0
first_span_task = None

for i, task in enumerate(tasks):
    doc_text = task['data']['text']
    ann = task['annotations'][0]
    sdk_errs = li.validate_prediction(ann, return_errors=True)
    check(sdk_errs == [], f'task {i}: annotation valid in LabelInterface ({sdk_errs})')
    slice_errs = check_slices_and_relations(doc_text, ann['result'], valid_rel_labels)
    check(slice_errs == [], f'task {i}: annotation text slices & relations exact ({slice_errs})')
    for item in ann['result']:
        if item.get('type') == 'labels':
            span_count += 1
            if first_span_task is None:
                first_span_task = (doc_text, ann)
        elif item.get('type') == 'relation':
            rel_count += 1
    for j, pred in enumerate(task.get('predictions', [])):
        p_sdk_errs = li.validate_prediction(pred, return_errors=True)
        check(p_sdk_errs == [], f'task {i} prediction {j}: valid in LabelInterface ({p_sdk_errs})')
        p_slice_errs = check_slices_and_relations(doc_text, pred['result'], valid_rel_labels)
        check(p_slice_errs == [], f'task {i} prediction {j}: text slices & relations exact ({p_slice_errs})')

check(span_count > 0, f'verified {span_count} annotation span(s) and {rel_count} relation(s)')

# Verify Label Studio Converter (JSON_MIN) reads the export cleanly.
work = tempfile.mkdtemp(prefix='verify-text-ls-')
try:
    with_ids = os.path.join(work, 'with-ids.json')
    with open(with_ids, 'w', encoding='utf8') as f:
        json.dump([dict(t, id=idx + 1) for idx, t in enumerate(tasks)], f, ensure_ascii=False)
    conv = Converter(config=config, project_dir=None, download_resources=False)
    conv.convert(with_ids, os.path.join(work, 'min'), 'JSON_MIN', is_dir=False)
    mins = json.load(open(os.path.join(work, 'min', 'result.json'), encoding='utf8'))
    check(len(mins) == len(tasks), f'Converter JSON_MIN produced {len(mins)} task(s)')
finally:
    shutil.rmtree(work, ignore_errors=True)

# Deliberately broken copies must be caught.
if first_span_task is not None:
    doc_text, ann = first_span_task
    span_idx = next(idx for idx, r in enumerate(ann['result']) if r.get('type') == 'labels')

    def broken_sdk(mutate):
        a = copy.deepcopy(ann)
        mutate(a['result'])
        return li.validate_prediction(a, return_errors=True)

    check(
        broken_sdk(lambda r: r[span_idx]['value'].__setitem__('labels', ['__NON_EXISTENT_LABEL__'])) != [],
        'catches unknown label not in config',
    )
    check(
        broken_sdk(lambda r: r[span_idx].__setitem__('type', 'textarea')) != [],
        'catches wrong result type',
    )
    check(
        broken_sdk(lambda r: r[span_idx].__setitem__('to_name', 'image')) != [],
        'catches wrong to_name',
    )

    bad_slice_ann = copy.deepcopy(ann)
    bad_slice_ann['result'][span_idx]['value']['text'] = '__WRONG_SLICE__'
    check(
        check_slices_and_relations(doc_text, bad_slice_ann['result'], valid_rel_labels) != [],
        'catches mismatched span text slice',
    )

    bad_rel_ann = copy.deepcopy(ann)
    bad_rel_ann['result'].append({
        'from_id': bad_rel_ann['result'][span_idx]['id'],
        'to_id': '__MISSING_SPAN__',
        'type': 'relation',
        'direction': 'right',
        'labels': ['rel'],
    })
    check(
        check_slices_and_relations(doc_text, bad_rel_ann['result'], valid_rel_labels) != [],
        'catches dangling relation endpoint',
    )

total = passed + len(failures)
print(f'{passed}/{total} checks passed' if not failures else f'{len(failures)} failed ({passed}/{total} passed)')
sys.exit(1 if failures else 0)
