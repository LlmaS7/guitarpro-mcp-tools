"""Byte-preserving GP8 backing-track edits. Never resolve filenames outside the ZIP."""
import hashlib
import io
import json
import math
import uuid
import xml.etree.ElementTree as ET
import zipfile
from gpif import SCORE, archive, full_span, parse

PREFS = 'Content/Preferences.json'
LIMIT = 16 * 1024**2


def field(parent, tag, value):
    node = ET.SubElement(parent, tag)
    node.text = str(value)
    return node


def xml_with_text(node, fields):
    # GP8 reads these strings specifically from CDATA. With plain XML text,
    # Save As silently clears asset paths and drops the embedded recording.
    chunks = {}
    for key in fields:
        child = node.find(key)
        token = ('__GP8_' + key + '__').encode()
        text = child.text.replace(']]>', ']]]]><![CDATA[>').encode('utf-8')
        chunks[token] = b'<![CDATA[' + text + b']]>'
        child.text = token.decode()
    parts = ET.tostring(node, 'utf-8')
    import re
    return re.sub(b'|'.join(chunks), lambda m: chunks[m.group()], parts)


def frames(ms):
    value = math.floor(ms * 44.1 + .5)
    if abs(value) > 2147483647:
        raise ValueError('Time outside the GP8 frame range')
    return value


def sync_xml(points, bpm, padding):
    nodes, previous, tempo = [], None, bpm
    for i, point in enumerate(points):
        offset = frames(point['timeMs']) + padding
        if not 0 <= offset <= 2147483647 or (previous is not None and offset <= previous):
            raise ValueError('Invalid or coincident GP8 sync frames')
        previous = offset
        if i+1 < len(points):
            other = points[i+1]
            tempo = round(60000 * (other['beat'] - point['beat']) / (other['timeMs'] - point['timeMs']), 7)
        if not math.isfinite(tempo) or tempo <= 0:
            raise ValueError('Invalid sync tempo')
        a = ET.Element('Automation')
        field(a, 'Type', 'SyncPoint')
        field(a, 'Linear', 'false')
        field(a, 'Bar', point['playbackBar']-1)
        field(a, 'Position', point['position'])
        field(a, 'Visible', 'true')
        value = ET.SubElement(a, 'Value')
        field(value, 'BarIndex', point['bar']-1)
        field(value, 'BarOccurrence', point['occurrence']-1)
        field(value, 'ModifiedTempo', tempo)
        field(value, 'OriginalTempo', bpm)
        field(value, 'FrameOffset', offset)
        nodes.append(ET.tostring(a, 'utf8', xml_declaration=False))
    return b''.join(nodes)


def track_xml(key, padding):
    track = ET.Element('BackingTrack')
    for tag, value in [('IconId', 21), ('Color', '0 0 0'), ('Name', 'Audio Track'),
                       ('ShortName', 'a.track'), ('PlaybackState', 'Default')]:
        field(track, tag, value)
    strip = ET.SubElement(track, 'ChannelStrip')
    field(strip, 'Parameters', ' '.join(['0.5']*9 + ['0', '0.5', '0.5', '0.8', '0.5', '0.5', '0.5']))
    for tag, value in [('Enabled', 'true'), ('Source', 'Local'), ('AssetId', key),
                       ('YouTubeVideoUrl', ''), ('Filter', 6), ('FramesPerPixel', 300),
                       ('FramePadding', padding), ('Semitones', 0), ('Cents', 0)]:
        field(track, tag, value)
    return xml_with_text(track, ['Name', 'ShortName'])


def settings(src, present):
    def get(name):
        if name not in src.namelist():
            return {}
        if src.getinfo(name).file_size > 1024**2:
            raise ValueError('Oversized GP8 settings')
        result = json.loads(src.read(name))
        if not isinstance(result, dict):
            raise ValueError('Invalid GP8 settings')
        return result
    meta, prefs = get('meta.json'), get(PREFS)
    view = prefs.setdefault('view', {})
    if not isinstance(view, dict):
        raise ValueError('Invalid GP8 view settings')
    view['backingTrackVisible'] = present
    if present:
        meta.update(hasAudio=True)
        meta.setdefault('version', '1.0.0')
        view.setdefault('backingTrackHeight', 240)
    else:
        meta.pop('hasAudio', None)
    return {k: json.dumps(v, allow_nan=False).encode() for k, v in [('meta.json', meta), (PREFS, prefs)]}


def backing(raw, req):
    size, action = req['scoreSize'], req['action']
    src = archive(raw[:size])
    data = src.read(SCORE)
    root, spans = parse(data, True, {'Assets', 'Asset', 'BackingTrack', 'Tracks', 'Automations',
                                    'Automation', 'MasterTrack', 'ScoreViews', 'GPIF'})
    for path in ['Assets', 'BackingTrack', 'MasterTrack', 'MasterTrack/Automations', 'Tracks']:
        if len(root.findall(path)) > 1:
            raise ValueError('Ambiguous GPIF ' + path)
    track = root.find('BackingTrack')
    syncs = [a for a in root.findall('MasterTrack/Automations/Automation') if a.findtext('Type') == 'SyncPoint']
    assets = {a.get('id'): a for a in root.findall('Assets/Asset')}
    if None in assets or len(assets) != len(root.findall('Assets/Asset')):
        raise ValueError('Ambiguous asset IDs')
    key = track.findtext('AssetId') if track is not None else None
    asset = assets.get(key)
    name = asset.findtext('EmbeddedFilePath', '') if asset is not None else ''
    valid = (name.startswith('Content/Assets/') and not any(c in name for c in '\\:\0')
             and not {'', '..', '.'}.intersection(name.split('/')) and name in src.namelist())
    if action == 'inspect':
        result = dict(present=track is not None, embedded=valid, syncPoints=len(syncs))
        if track is not None:
            result.update(enabled=track.findtext('Enabled') != 'false',
                          offsetMs=-int(track.findtext('FramePadding', '0')) / 44.1)
        if valid:
            result.update(sizeBytes=src.getinfo(name).file_size, sha256=hashlib.sha256(src.read(name)).hexdigest())
        return json.dumps(result).encode()

    edits, remove = [], set()
    members = settings(src, action == 'embed')

    def insert(node, payload):
        start, end = spans[node]
        if data[data.index(b'>', start)-1:data.index(b'>', start)] == b'/':
            # Empty container. Expand only the closing delimiter.
            edits.append((end-2, end, b'>' + payload + ('</' + node.tag + '>').encode()))
        else:
            edits.append((end, end, payload))

    if action == 'embed':
        if track is not None or syncs:
            raise ValueError('Existing audio or sync points; detach explicitly before embedding')
        audio = raw[size:]
        if not audio or len(audio) > LIMIT or len(audio) + size > LIMIT:
            raise ValueError('Keep the external reference: 16 MiB limit')
        # GP8 uses UUIDv5 in the X.500 namespace to identify the original asset.
        digest = hashlib.sha1(uuid.NAMESPACE_X500.bytes + audio).digest()[:16]
        uid = str(uuid.UUID(bytes=digest, version=5))
        name = 'Content/Assets/' + uid + '.wav'
        if name in src.namelist():
            raise ValueError('Embedded member already exists')
        members[name] = audio
        key = next(str(i) for i in range(len(assets)+1) if str(i) not in assets)
        new = ET.Element('Asset', id=key)
        field(new, 'OriginalFilePath', req['file'])
        field(new, 'OriginalFileSha1', uid)
        field(new, 'EmbeddedFilePath', name)
        fragment = xml_with_text(new, ['OriginalFilePath', 'OriginalFileSha1', 'EmbeddedFilePath'])
        if root.find('Assets') is None:
            views = root.find('ScoreViews')
            at = spans[views][0] if views is not None else spans[root][1]
            edits.append((at, at, b'<Assets>' + fragment + b'</Assets>'))
        else:
            insert(root.find('Assets'), fragment)
        points = req['points']
        padding = -frames(points[0]['timeMs'])
        at = spans[root.find('Tracks')][0]
        edits.append((at, at, track_xml(key, padding)))
        autos = sync_xml(points, req['bpm'], padding)
        if root.find('MasterTrack/Automations') is None:
            insert(root.find('MasterTrack'), b'<Automations>' + autos + b'</Automations>')
        else:
            insert(root.find('MasterTrack/Automations'), autos)
    elif action == 'detach':
        if track is None:
            raise ValueError('No backing track to detach')
        for node in [track, *syncs]:
            edits.append((*full_span(data, spans, node), b''))
        shared = any(n is not track.find('AssetId') and (n.text or '').strip() == key for n in root.iter('AssetId'))
        shared |= any(v == key for n in root.iter() for k, v in n.attrib.items() if k.lower() == 'assetid')
        if asset is not None and not shared:
            edits.append((*full_span(data, spans, asset), b''))
            if valid and sum((n.text or '').strip() == name for n in root.iter('EmbeddedFilePath')) == 1:
                remove.add(name)
    else:
        raise ValueError('Unknown backing action')

    cursor, parts = 0, []
    for lo, hi, replacement in sorted(edits):
        if lo < cursor:
            raise ValueError('Overlapping edits')
        parts.extend([data[cursor:lo], replacement])
        cursor = hi
    members[SCORE] = b''.join([*parts, data[cursor:]])
    parse(members[SCORE], False)
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as dst:
        dst.comment = src.comment
        for item in src.infolist():
            if item.filename not in remove:
                body = members.pop(item.filename) if item.filename in members else src.read(item)
                dst.writestr(item, body)
        for key, body in members.items():
            item = zipfile.ZipInfo(key, date_time=src.getinfo(SCORE).date_time)
            dst.writestr(item, body, compress_type=zipfile.ZIP_STORED)
    result = out.getvalue()
    if len(result) > LIMIT:
        raise ValueError(f'Estimated {len(result)} bytes exceeds 16 MiB. Keep the external reference')
    archive(result)
    return result
