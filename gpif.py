"""Preflight GPIF and patch selected fields without rebuilding the score."""
import io, json, math, re, sys, zipfile
import xml.etree.ElementTree as ET
import xml.parsers.expat as expat
from xml.sax.saxutils import escape

SCORE = 'Content/score.gpif'
STYLE = 'Content/BinaryStylesheet'
FIELDS = dict(title='Title', subtitle='SubTitle', artist='Artist', album='Album',
              words='Words', music='Music', wordsAndMusic='WordsAndMusic', tabber='Tabber',
              copyright='Copyright', instructions='Instructions', notices='Notices')
HEADERS = {k: ('Subtitle' if k == 'subtitle' else v) for k, v in FIELDS.items()
           if k not in ('copyright', 'instructions', 'notices')}
ALIGN = ('left', 'center', 'right')
NUMBER = re.compile(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?', re.ASCII)


def style_records(data):
    # Keep the original type and payload bytes even for settings we don't know.
    stream = io.BytesIO(data)

    def take(n):
        value = stream.read(n)
        if len(value) != n:
            raise ValueError('Truncated BinaryStylesheet')
        return value

    count = int.from_bytes(take(4), 'big')
    if count > 65535:
        raise ValueError('Unsupported BinaryStylesheet size')
    widths = {0: 1, 1: 4, 2: 4, 4: 8, 5: 8, 6: 16, 7: 4}
    records = {}
    for _ in range(count):
        key = take(take(1)[0]).decode()
        kind = take(1)[0]
        if not key or key in records:
            raise ValueError('Empty or duplicate BinaryStylesheet key')
        if kind == 3:
            size = take(2)
            length = int.from_bytes(size, 'big')
            if length > 32767:
                raise ValueError('Unsupported BinaryStylesheet string length')
            value = size + take(length)
        elif kind in widths:
            value = take(widths[kind])
        else:
            raise ValueError('Unknown BinaryStylesheet type')
        records[key] = (kind, value)
    if stream.read(1):
        raise ValueError('Unexpected trailing BinaryStylesheet data')
    return records


def header_keys(name):
    return {'text': 'Header/' + name, 'align': 'Header/' + name + 'Alignment',
            'visible': 'Header/draw' + name}


def read_header(records):
    header = {}
    for field, name in HEADERS.items():
        for attr, key in header_keys(name).items():
            if key not in records:
                continue
            kind, value = records[key]
            if attr == 'text' and kind == 3:
                decoded = value[2:].decode()
            elif attr == 'align' and kind == 1 and int.from_bytes(value, 'big') < len(ALIGN):
                decoded = ALIGN[int.from_bytes(value, 'big')]
            elif attr == 'visible' and kind == 0 and value in (b'\x00', b'\x01'):
                decoded = bool(value[0])
            else:
                raise ValueError('Unsupported BinaryStylesheet value for ' + key)
            header.setdefault(field, {})[attr] = decoded
    return header


def stylesheet(src, root):
    if len(root.findall('GPVersion')) != 1 or not re.fullmatch(r'8(?:\.\d+)*', root.findtext('GPVersion', '').strip()):
        raise ValueError('Header templates require GPVersion 8')
    if STYLE not in src.namelist():
        raise ValueError('Missing Content/BinaryStylesheet')
    return style_records(src.read(STYLE))


def patch_header(records, header):
    expected = read_header(records)
    if not isinstance(header, dict) or not header:
        raise ValueError('Expected header changes')
    for field, changes in header.items():
        if field not in HEADERS or not isinstance(changes, dict) or not changes:
            raise ValueError('Unsupported or empty header field')
        keys = header_keys(HEADERS[field])
        for attr, value in changes.items():
            if attr == 'text' and isinstance(value, str) and '\0' not in value:
                raw = value.encode()
                if len(raw) > 32767:
                    raise ValueError('Header text exceeds 32767 UTF-8 bytes')
                encoded = (3, len(raw).to_bytes(2, 'big') + raw)
            elif attr == 'align' and value in ALIGN:
                encoded = (1, ALIGN.index(value).to_bytes(4, 'big'))
            elif attr == 'visible' and isinstance(value, bool):
                encoded = (0, bytes([value]))
            else:
                raise ValueError('Invalid header setting')
            records[keys[attr]] = encoded
        expected.setdefault(field, {}).update(changes)

    out = bytearray(len(records).to_bytes(4, 'big'))
    for key, (kind, value) in records.items():
        raw = key.encode()
        out.extend(bytes([len(raw)]) + raw + bytes([kind]) + value)
    if read_header(style_records(out)) != expected:
        raise ValueError('Header did not survive round trip')
    return bytes(out)


def parse(data, build, extra=()):
    if len(data) > 24*1024**2 or b'\0' in data:
        raise ValueError('Expected UTF-8 GPIF up to 24 MiB')
    data.decode('utf8')
    parser = expat.ParserCreate()
    stack, spans = [], {}
    seen, track = set(), 0
    # Feed the same parser events into the lookup tree and the byte index.
    # Preflight alone never needs to allocate a second copy of the score.
    tree = ET.TreeBuilder() if build else None
    targets = {*FIELDS.values(), 'Name', 'Parameters', *extra}

    def reject(*args):
        raise ValueError('DTD disabled')

    def start(tag, attrs):
        nonlocal track
        if len(stack) >= 128:
            raise ValueError('XML too deep')
        if tag == 'Track' and stack == ['GPIF', 'Tracks']:
            track += 1
        if (tag in targets and stack == ['GPIF', 'Score'] or
                tag == 'Name' and stack == ['GPIF', 'Tracks', 'Track']):
            key = tag if len(stack) == 2 else 'track' + str(track)
            if key in seen:
                raise ValueError('Duplicate field ' + key)
            seen.add(key)
        stack.append(tag)
        if tree is not None:
            node = tree.start(tag, attrs)
            if tag in targets:
                spans[node] = parser.CurrentByteIndex

    def end(tag):
        stack.pop()
        if tree is not None:
            node = tree.end(tag)
            if tag in targets:
                spans[node] = (spans[node], parser.CurrentByteIndex)

    parser.StartDoctypeDeclHandler = reject
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    if tree is not None:
        parser.CharacterDataHandler = tree.data
    parser.Parse(data, True)
    if tree is not None:
        root = tree.close()
        if root.tag != 'GPIF':
            raise ValueError('Expected GPIF root')
        return root, spans


def content_span(data, spans, node):
    if len(node) or node.attrib:
        raise ValueError('Expected plain GPIF field ' + node.tag)
    pos, end = spans[node]
    start = data.index(b'>', pos) + 1
    if data[start-2:start] == b'/>':
        return pos, start, True
    return start, end, False


def ordered_tracks(root):
    tracks = root.findall('Tracks/Track')
    order = root.findtext('MasterTrack/Tracks', '').split()
    index = {t.get('id'): t for t in tracks}
    if None in index or len(index) != len(tracks) or sorted(order) != sorted(index):
        raise ValueError('Ambiguous track order')
    return [index[key] for key in order]


def tag_nodes(root):
    nodes = {field: root.find('Score/' + tag) for field, tag in FIELDS.items()}
    for i, track in enumerate(ordered_tracks(root), 1):
        nodes['track' + str(i)] = track.find('Name')
    return {key: node for key, node in nodes.items() if node is not None}


def report(label, values):
    result = json.dumps(values, allow_nan=False, ensure_ascii=False).encode()
    if len(result) > 48000:
        raise ValueError(label + ' report exceeds 48 KB')
    return result


def read_tags(src, root):
    fields = {key: node.text or '' for key, node in tag_nodes(root).items()}
    try:
        header = read_header(stylesheet(src, root))
    except ValueError as exc:
        return report('Tag', dict(fields=fields, header=None, warnings=[str(exc)]))
    return report('Tag', dict(fields=fields, header=header, warnings=[]))


def parameters(node):
    params = node.findall('Parameters')
    if len(params) != 1 or len(params[0]) or not params[0].text:
        return None
    tokens = params[0].text.split()
    if not tokens or not all(map(NUMBER.fullmatch, tokens)):
        return None
    values = [float(t) for t in tokens]
    return values if all(map(math.isfinite, values)) else None


def parameter_edits(data, spans, node, old, updates):
    params = node.find('Parameters')
    start, end, empty = content_span(data, spans, params)
    tokens = list(re.finditer(rb'\S+', data[start:end]))
    if empty or [m.group().decode() for m in tokens] != params.text.split():
        raise ValueError('Expected plain numeric parameters')
    for i, value in updates.items():
        if type(value) not in (float, int) or not 0 <= value <= 1:
            raise ValueError('Expected normalized parameters in 0..1')
        if value != old[i]:
            token = tokens[i]
            yield start+token.start(), start+token.end(), str(value).encode()


def effect_edits(data, spans, sounds, edits):
    seen = set()
    if not edits:
        raise ValueError('Expected effect edits')
    for edit in edits:
        if set(edit) != {'sound', 'effect', 'id', 'parameters'}:
            raise ValueError('Expected sound, effect, id and parameters')
        s, e = edit['sound'], edit['effect']
        if type(s) != int or type(e) != int or not 1 <= s <= len(sounds) or (s, e) in seen:
            raise ValueError('Invalid sound or duplicate effect edit')
        seen.add((s, e))
        chains = sounds[s-1].findall('RSE/EffectChain')
        effects = chains[0].findall('Effect') if len(chains) == 1 else []
        if not 1 <= e <= len(effects):
            raise ValueError('Missing or ambiguous RSE effect')
        effect = effects[e-1]
        if not edit['id'] or effect.get('id') != edit['id']:
            raise ValueError('RSE effect id mismatch')
        old, new = parameters(effect), edit['parameters']
        if not old or not all(0 <= x <= 1 for x in old) or not isinstance(new, list) or len(new) != len(old):
            raise ValueError('Expected the same number of normalized effect parameters')
        yield from parameter_edits(data, spans, effect, old, dict(enumerate(new)))


def mixer(data, root, spans, changes):
    tracks = ordered_tracks(root)
    rows, edits, pending = [], [], {}
    for change in changes.get('mix', []):
        i = change['track']
        if (type(i) != int or not 1 <= i <= len(tracks) or i in pending or len(change) < 2
                or set(change) - {'track', 'pan', 'volume', 'effects'}):
            raise ValueError('Invalid, duplicate or empty mix edit')
        pending[i] = change
    for i, track in enumerate(tracks, 1):
        strips = track.findall('RSE/ChannelStrip')
        params = parameters(strips[0]) if len(strips) == 1 and strips[0].get('version') == 'E56' else None
        supported = params and len(params) == 16
        sounds = track.findall('Sounds/Sound')
        if changes.get('readMix'):
            info = [dict(name=s.findtext('Name'), path=s.findtext('Path'), role=s.findtext('Role'),
                         program=s.findtext('MIDI/Program'),
                         effects=[dict(id=e.get('id'), parameters=parameters(e))
                                  for e in s.findall('RSE/EffectChain/Effect')]) for s in sounds]
            refs = [a.findtext('Value') for a in track.findall('Automations/Automation') if a.findtext('Type') == 'Sound']
            rows.append(dict(track=i, name=track.findtext('Name'), engine=track.findtext('AudioEngineState'),
                             pan=params[11]*16 if supported else None, volume=params[12]*16 if supported else None,
                             sounds=info, soundReferences=refs))
        if i in pending:
            change = pending[i]
            updates = {}
            for field, pos in [('pan', 11), ('volume', 12)]:
                if field in change:
                    if not supported:
                        raise ValueError('Expected E56 strip with 16 parameters')
                    value = change[field]
                    if type(value) not in (float, int) or not 0 <= value <= 16:
                        raise ValueError('Expected pan and volume in 0..16')
                    updates[pos] = value / 16
            if updates:
                edits.extend(parameter_edits(data, spans, strips[0], params, updates))
            if 'effects' in change:
                edits.extend(effect_edits(data, spans, sounds, change['effects']))
    return report('Mix', rows) if changes.get('readMix') else edits


def process(raw, changes):
    src = zipfile.ZipFile(io.BytesIO(raw))
    names = src.namelist()
    if len(names) > 1024 or len(set(names)) != len(names) or sum(i.file_size for i in src.infolist()) > 64*1024**2:
        raise ValueError('Unexpected archive size or duplicate entries')
    data = src.read(SCORE)
    extra = {'AudioEngineState'} if changes.get('rseCopy') else set()
    if 'patch' in changes:
        extra.update({'Bars','Voices','Beats','Notes','Rhythms','Automations','Automation','Track'})
    parsed = parse(data, bool(changes), extra)
    if not changes:
        return b'OK'
    root, spans = parsed
    if changes.get('readTags'):
        return read_tags(src, root)
    if changes.get('fingerprints'):
        import hashlib

        def digest(payload):
            return hashlib.sha256(payload).hexdigest()

        def section(parent, name):
            return [digest(ET.tostring(item)) for item in parent.findall(name)]

        tracks = ordered_tracks(root)
        result = {
            'layout': {n: digest(src.read(n)) for n in names if n != SCORE and n.endswith(('Stylesheet', 'Configuration'))},
            'otherMembers': {n: digest(src.read(n)) for n in names if n != SCORE and not n.endswith(('Stylesheet', 'Configuration'))},
            'credits': section(root, 'Score'),
            'master': section(root, 'MasterTrack'),
            'rse': [[section(t, name) for name in ('RSE', 'Sounds', 'AudioEngineState')] for t in tracks],
            'automations': [section(t, 'Automations') for t in tracks],
            'trackSettings': section(root, 'Tracks'),
        }
        return json.dumps(result).encode()
    replacements, fields, edits = {}, {}, []
    if changes.get('importView'):
        # alphaTab clones Notes and Beats, but reuses mutable Bar/Voice
        # instances. Materialize only those aliases in the decoder view.
        # Never publish or send this view to the native renderer.
        changed = False
        parents = root.findall('MasterBars/MasterBar')
        for tag in ('Bar', 'Voice'):
            seen = set()
            pool = root.find(tag + 's')
            if pool is None:
                break
            index = {n.get('id'): n for n in pool.findall(tag)}
            next_id = max((int(v) for v in index if v and v.isdecimal()), default=-1) + 1
            children = []
            for parent in parents:
                refs = parent.find(tag + 's')
                if refs is None or not refs.text:
                    continue
                keys = refs.text.split()
                for i, key in enumerate(keys):
                    if key == '-1' or key not in index:
                        continue
                    child = index[key]
                    if key in seen:
                        from copy import deepcopy
                        if len(children) > 65536:
                            raise ValueError('Too many staff or voice references')
                        child = deepcopy(child)
                        keys[i] = str(next_id)
                        child.set('id', keys[i])
                        next_id += 1
                        pool.append(child)
                        changed = True
                    seen.add(key)
                    children.append(child)
                refs.text = ' '.join(keys)
            parents = children
        if not changed:
            return b'OK'
        replacements[SCORE] = ET.tostring(root, encoding='utf-8')
    elif changes.get('rseCopy'):
        states = [track.find("AudioEngineState") for track in ordered_tracks(root)]
        if not states or not all(n is not None and n.text == 'MIDI' for n in states):
            return raw
        for node in states:
            lo, hi, _ = content_span(data, spans, node)
            edits.append((lo, hi, b'RSE'))
    elif 'patch' in changes:
        from notation import patch
        edits = patch(data, spans, root, ordered_tracks(root), changes['patch'])
    elif 'mix' in changes or 'readMix' in changes:
        edits = mixer(data, root, spans, changes)
        if isinstance(edits, bytes):
            return edits
    else:
        if 'header' in changes:
            replacements[STYLE] = patch_header(stylesheet(src, root), changes['header'])
        fields = {k: v for k, v in changes.items() if k != 'header'}
        nodes = tag_nodes(root)
        for key, value in fields.items():
            if key not in nodes:
                raise ValueError('Missing GPIF field ' + key)
            node = nodes[key]
            start, end, empty = content_span(data, spans, node)
            text = escape(value)
            if empty:
                text = f'<{node.tag}>{text}</{node.tag}>'
            edits.append((start, end, text.encode()))

    if edits:
        # Copy the XML once regardless of how many parameters were changed.
        parts, cursor = [], 0
        for start, end, text in sorted(edits):
            if start < cursor:
                raise ValueError('Overlapping GPIF edits')
            parts.extend((data[cursor:start], text))
            cursor = end
        data = b''.join([*parts, data[cursor:]])
        check = ET.fromstring(data)
        if fields:
            after = tag_nodes(check)
            if any((after[k].text or '') != v for k, v in fields.items()):
                raise ValueError('Tags did not survive round trip')
        replacements[SCORE] = data
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as dst:
        dst.comment = src.comment
        for item in src.infolist():
            dst.writestr(item, replacements[item.filename] if item.filename in replacements else src.read(item))
    return out.getvalue()


if __name__ == '__main__':
    try:
        changes = json.loads(sys.stdin.buffer.readline())
        sys.stdout.buffer.write(process(sys.stdin.buffer.read(), changes))
    except Exception as exc:
        sys.exit(str(exc))
