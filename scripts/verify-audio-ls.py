"""Real-reader check of the audio editor's Label Studio export (run by hand, not by npm test).

Needs label-studio-sdk (tested with 2.1.2; `py -3.12 -m pip install label-studio-sdk==2.1.2`) and Node.
Usage: py -3.12 scripts/verify-audio-ls.py [--keep]
It builds labeled items (Turkish and Arabic names, spaces, XML characters, overlapping speakers, events, a scene and
pending pre-labels), runs the app's exporter (verify-audio-run.mjs), then:
  1. parses labelstudio-config.xml with Label Studio's LabelInterface;
  2. validates every annotation and prediction region against it (from_name, to_name, type, labels/choices in config);
  3. converts labelstudio.json with Label Studio's Converter (JSON_MIN) and compares every value with the input;
  4. checks that deliberately broken copies are caught (unknown label, wrong type, wrong to_name).
Exit code 0 = every check passed.
"""
import copy, json, os, shutil, subprocess, sys, tempfile
from label_studio_sdk.label_interface import LabelInterface
from label_studio_sdk.converter import Converter

HERE = os.path.dirname(os.path.abspath(__file__))
failures = []
def check(ok, what):
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        failures.append(what)

def region(**r):
    base = dict(id='a', lane='speech', start=1, end=2, label='S1', text='', emotion='', tags=[], source='manual', review='accepted')
    base.update(r)
    return base

items = [
    dict(rel='çağrılar/gün 1.wav', file='C:/data/gün 1.wav', duration=61.5, scene='ofis & büro', regions=[
        region(id='r1', start=0.5, end=2, label='Ayşe Yılmaz', text='merhaba <dünya>', emotion='happy', tags=['laughter', 'rising']),
        region(id='r2', start=1.5, end=3.25, label='محمد', text='مرحبا', emotion='neutral'),  # overlaps r1
        region(id='r3', lane='event', start=2.75, end=3.0, label='kapı "çarpma"'),
        region(id='r4', start=10, end=11, label='SPEAKER_02', text='taslak', source='auto', review='pending', score=0.4),
    ]),
    dict(rel='b.mp3', file='C:/data/b.mp3', duration=3, scene='park', regions=[]),
]
work = tempfile.mkdtemp(prefix='verify-audio-')
try:
    with open(os.path.join(work, 'items.json'), 'w', encoding='utf8') as f:
        json.dump(items, f, ensure_ascii=False)
    run = subprocess.run(['node', os.path.join(HERE, 'verify-audio-run.mjs'), work], capture_output=True, text=True, encoding='utf8')
    check(run.returncode == 0, f'exporter ran {run.stderr.strip()}')
    out = os.path.join(work, 'out')
    written = json.loads(run.stdout)['written']
    check('subtitles/çağrılar__gün 1.wav.vtt' in written and os.path.isfile(os.path.join(out, 'subtitles', 'çağrılar__gün 1.wav.vtt')),
          'per-file outputs keep the Turkish file name')
    config = open(os.path.join(out, 'labelstudio-config.xml'), encoding='utf8').read()
    tasks = json.load(open(os.path.join(out, 'labelstudio.json'), encoding='utf8'))

    li = LabelInterface(config)
    li.validate()  # raises on a config Label Studio would refuse
    check(sorted(li._controls) == ['emotion', 'event', 'scene', 'speaker', 'tags', 'transcription'], f'config controls: {sorted(li._controls)}')
    check(set(li.get_control('speaker').labels) == {'Ayşe Yılmaz', 'محمد', 'SPEAKER_02'}, 'speaker labels read back unescaped')
    check(li.get_control('event').labels == ['kapı "çarpma"'], 'event label with quotes read back')

    def errors(obj):
        return li.validate_prediction(obj, return_errors=True)
    for i, t in enumerate(tasks):
        check(errors(t['annotations'][0]) == [], f'task {i}: annotation regions valid')
        for p in t.get('predictions', []):
            check(errors(p) == [], f'task {i}: prediction regions valid')
    check(len(tasks) == 2 and 'predictions' not in tasks[1], 'one task per file; no empty predictions')

    # The Converter reads Label Studio's own exports, where every task has an id; ours is an import file without one.
    with open(os.path.join(work, 'with-ids.json'), 'w', encoding='utf8') as f:
        json.dump([dict(t, id=i + 1) for i, t in enumerate(tasks)], f, ensure_ascii=False)
    conv = Converter(config=config, project_dir=None, download_resources=False)
    conv.convert(os.path.join(work, 'with-ids.json'), os.path.join(work, 'min'), 'JSON_MIN', is_dir=False)
    mins = json.load(open(os.path.join(work, 'min', 'result.json'), encoding='utf8'))
    first = mins[0]
    speakers = sorted((v['start'], v['end'], v['labels'][0]) for v in first['speaker'])
    check(speakers == [(0.5, 2, 'Ayşe Yılmaz'), (1.5, 3.25, 'محمد')], f'JSON_MIN speakers {speakers}')
    # JSON_MIN flattens per-region text and single choices to plain values, in result order.
    check(first['transcription'] == ['merhaba <dünya>', 'مرحبا'], f"JSON_MIN transcripts {first['transcription']}")
    check([v['labels'][0] for v in first['event']] == ['kapı "çarpma"'], 'JSON_MIN event label')
    check(first['scene'] == 'ofis & büro' and mins[1]['scene'] == 'park', f"JSON_MIN scenes {first['scene']!r} {mins[1].get('scene')!r}")
    check(first['emotion'] == ['happy', 'neutral'], f"JSON_MIN emotions {first['emotion']}")
    check(first['tags'] == {'start': 0.5, 'end': 2, 'channel': 0, 'choices': ['laughter', 'rising']}, f"JSON_MIN tags {first['tags']}")
    check('SPEAKER_02' not in json.dumps(first, ensure_ascii=False), 'pending pre-label is not in the annotation')

    # The checks above must be able to fail: each broken copy has to be caught.
    ann = tasks[0]['annotations'][0]
    def broken(edit):
        a = copy.deepcopy(ann)
        edit(a['result'])
        return errors(a)
    check(broken(lambda r: r[0]['value'].__setitem__('labels', ['Nobody'])) != [], 'catches a label not in the config')
    check(broken(lambda r: r[0].__setitem__('type', 'textarea')) != [], 'catches a wrong result type')
    check(broken(lambda r: r[0].__setitem__('to_name', 'image')) != [], 'catches a wrong to_name')
finally:
    if '--keep' in sys.argv:
        print('kept', work)
    else:
        shutil.rmtree(work, ignore_errors=True)
print(f'{len(failures)} failed' if failures else 'all checks passed')
sys.exit(1 if failures else 0)
