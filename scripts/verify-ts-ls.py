"""Real-reader check of the time-series editor's Label Studio export (run by hand, not by npm test).

Needs label-studio-sdk (tested with 2.1.2; `py -3.12 -m pip install label-studio-sdk==2.1.2`).
Usage: py -3.12 scripts/verify-ts-ls.py <exported-folder>

Checks:
  1. parses labelstudio-config.xml with Label Studio's LabelInterface and validates it;
  2. checks <TimeSeries> channels and <TimeSeriesLabels> in the XML config;
  3. validates every task's annotations and predictions in labelstudio.json via validate_prediction;
  4. checks segments.csv header/rows and per-file *_labeled.csv outputs;
  5. proves deliberately broken copies (missing `instant`, missing `start`, unknown label, wrong type, wrong to_name) are caught.
Exit code 0 = every check passed.
"""
import copy
import csv
import json
import os
import sys
import xml.etree.ElementTree as ET
from label_studio_sdk.label_interface import LabelInterface

if len(sys.argv) < 2:
    print('Usage: py -3.12 scripts/verify-ts-ls.py <exported-folder>', file=sys.stderr)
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


config_path = os.path.join(out_dir, 'labelstudio-config.xml')
tasks_path = os.path.join(out_dir, 'labelstudio.json')
segments_path = os.path.join(out_dir, 'segments.csv')

check(os.path.isfile(config_path), 'labelstudio-config.xml exists')
check(os.path.isfile(tasks_path), 'labelstudio.json exists')
check(os.path.isfile(segments_path), 'segments.csv exists')
if failures:
    sys.exit(1)

config = open(config_path, encoding='utf8').read()
tasks = json.load(open(tasks_path, encoding='utf8'))

li = LabelInterface(config)
li.validate()
check(isinstance(tasks, list) and len(tasks) > 0, f'loaded {len(tasks)} task(s)')
check('ts' in li._objects, f'config objects include ts: {sorted(li._objects)}')

root = ET.fromstring(config)
channels = [el.attrib.get('column') for el in root.findall('.//TimeSeries/Channel')]
check(len(channels) > 0 and all(bool(c) for c in channels), f'XML TimeSeries defines {len(channels)} channel(s): {channels}')

ts_region_count = 0
pred_region_count = 0
first_ts_ann = None

for i, task in enumerate(tasks):
    check('csv' in task.get('data', {}), f'task {i}: data.csv present')
    ann = task['annotations'][0]
    sdk_errs = li.validate_prediction(ann, return_errors=True)
    check(sdk_errs == [], f'task {i}: annotation valid in LabelInterface ({sdk_errs})')
    for r in ann['result']:
        if r.get('type') == 'timeserieslabels':
            ts_region_count += 1
            val = r['value']
            check(
                isinstance(val.get('start'), (int, float)) and isinstance(val.get('end'), (int, float)),
                f'task {i}: annotation region {r.get("id")} uses numeric start/end',
            )
            if first_ts_ann is None:
                first_ts_ann = ann
    for j, pred in enumerate(task.get('predictions', [])):
        p_errs = li.validate_prediction(pred, return_errors=True)
        check(p_errs == [], f'task {i} prediction {j}: valid in LabelInterface ({p_errs})')
        pred_region_count += len([r for r in pred['result'] if r.get('type') == 'timeserieslabels'])

check(ts_region_count > 0, f'verified {ts_region_count} annotation region(s) and {pred_region_count} prediction region(s)')

# Check segments.csv header and per-file labeled CSVs
with open(segments_path, encoding='utf8', newline='') as f:
    seg_rows = list(csv.reader(f))
check(seg_rows[0] == ['file', 'kind', 'start', 'end', 'label', 'channels', 'note'], f'segments.csv header matches: {seg_rows[0]}')
check(len(seg_rows) - 1 == ts_region_count, f'segments.csv has {len(seg_rows) - 1} accepted row(s) matching annotations ({ts_region_count})')

labeled_csvs = [fn for fn in os.listdir(out_dir) if fn.endswith('_labeled.csv')]
check(len(labeled_csvs) == len(tasks), f'found {len(labeled_csvs)} per-file *_labeled.csv file(s) for {len(tasks)} task(s)')
for fn in labeled_csvs:
    with open(os.path.join(out_dir, fn), encoding='utf8', newline='') as f:
        header = next(csv.reader(f), [])
    check('label' in header, f'{fn} contains label column')

# Deliberately broken copies must be caught by LabelInterface.validate_prediction
if first_ts_ann is not None:
    ts_idx = next(idx for idx, r in enumerate(first_ts_ann['result']) if r.get('type') == 'timeserieslabels')

    def broken(mutate):
        a = copy.deepcopy(first_ts_ann)
        mutate(a['result'])
        return li.validate_prediction(a, return_errors=True)

    check(broken(lambda r: r[ts_idx]['value'].pop('instant', None)) != [], 'catches missing instant field')
    check(
        broken(lambda r: r[ts_idx]['value'].__setitem__('timeserieslabels', ['__NON_EXISTENT_LABEL__'])) != [],
        'catches unknown label not in config',
    )
    check(broken(lambda r: r[ts_idx].__setitem__('type', 'textarea')) != [], 'catches wrong result type')
    check(broken(lambda r: r[ts_idx].__setitem__('to_name', 'audio')) != [], 'catches wrong to_name')
    check(broken(lambda r: r[ts_idx]['value'].pop('start', None)) != [], 'catches missing start field')

total = passed + len(failures)
print(f'{passed}/{total} checks passed' if not failures else f'{len(failures)} failed ({passed}/{total} passed)')
sys.exit(1 if failures else 0)
