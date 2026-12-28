"""Only synthetic GPIF produced by the paired node:test."""
import io
import json
import sys
import zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from gpif import SCORE, process, archive

base = sys.stdin.buffer.read()


def rewrite(raw, old, new):
    src = archive(raw)
    data = src.read(SCORE)
    assert old in data, old
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as target:
        for e in src.infolist():
            target.writestr(e, data.replace(old, new, 1) if e.filename == SCORE else src.read(e))
    return out.getvalue()


def analysis(before, after):
    raw = process(before+after, {'compaction': {'trusted': True, 'parentSize': len(before)}})
    info, data = raw.split(b'\n', 1)
    return json.loads(info), data


def patch(raw):
    return process(raw, {'patch': [dict(op='replaceNote', track=1, staff=1, bar=1,
                                        voice=1, beat=1, string=1, fret=6)]})


for old, new, reason in [
    (b'</GPIF>', b'<Custom beatRef="0"/></GPIF>', 'unknown XML'),
    (b'8.1.3', b'9.0.0', 'unsupported GPIF'),
    (b'<Voices>1', b'<Voices>9999', 'dangling'),
    (b'</Notes><Rhythms>', b'<Note id="0"/></Notes><Rhythms>', 'duplicate'),
    (b'</GPIF>', b'<Assets/></GPIF>', 'native media')]:
    bad = rewrite(patch(base), old, new)
    info, data = analysis(base, bad)
    assert not data and reason in str(info['reasons']), info

for old, new, kind in [
    (b'<Bars>1</Bars>', b'<Bars>0</Bars>', 'Bar'),
    (b'<Voices>1</Voices>', b'<Voices>0</Voices>', 'Voice'),
    (b'<Beats>1</Beats>', b'<Beats>0</Beats>', 'Beat'),
    (b'<Voices>0</Voices>', b'<Voices>0 -1 -1 1</Voices>', 'Voice')]:
    shared = rewrite(base, old, new)
    info, data = analysis(shared, patch(shared))
    assert info['before']['types'][kind]['shared'] == 1
    assert info['after']['types']['Note']['reachable'] >= 1
    if data:
        assert info['compacted']['types'][kind]['reachable'] == info['after']['types'][kind]['reachable']
        assert info['compacted']['types']['Rhythm']['reachable'] == 1
        src, dst = archive(shared), archive(data)
        assert all(dst.read(n) == src.read(n) for n in src.namelist() if n != SCORE)

# A detached original voice still refers to the previously active beat.
foreign = rewrite(base, b'</Voices><Beats>', b'<Voice id="9"><Beats>0</Beats></Voice></Voices><Beats>')
info, result = analysis(foreign, patch(foreign))
assert info['removed'] == 2, info
assert info['compacted']['types']['Beat']['orphaned'] == 1
assert info['compacted']['types']['Note']['orphaned'] == 1
