"""Edit standard GP part rows and their corresponding GP8 view members."""
import re
from xml.etree import ElementTree as ET

from notation import require


PART = 'Content/PartConfiguration'
LAYOUT = 'Content/LayoutConfiguration'
VIEW = 'Content/ScoreViews/{}.gpsv'
STYLE = 'Content/Stylesheets/scoreview{}.gpss'


def number(n):
    return n.to_bytes(4, 'big')


def title(name):
    # GP8's lazy view name is a length-delimited UTF-8 field, number 2.
    data = name.encode()
    prefix = bytearray([18])
    length = len(data)
    while length >= 128:
        prefix.append((length & 127) | 128)
        length >>= 7
    return bytes(prefix) + bytes([length]) + data


def update_views(root, members, n, index, track=None, flags=None):
    """Accept a full score plus one single-track part per track (not per staff)."""
    reason = 'Cannot safely update custom or malformed part layout'
    part, layout = members.get(PART, b''), members.get(LAYOUT, b'')
    end = 9 + 7*n
    require(len(part) == end+4 and part[:4] == number(n+1) and part[5:9] == number(n)
            and part[4] in (0, 1) and part[end:] == number(1), reason)
    full = bytearray(part[9:9+n])
    parts = [part[i:i+6] for i in range(9+n, end, 6)]
    require(all(row[0] in (0, 1) and row[1:5] == number(1) and row[5] <= 15 for row in parts)
            and all(flag <= 15 for flag in full), reason)
    require(len(layout) in (6+2*n, 10+2*n) and layout[:4] == number(4)
            and layout[4] <= 1 and layout[5] <= 1 and layout[6+2*n:] in (b'', number(0)), reason)
    columns = [bytearray(layout[i:i+n]) for i in (6, 6+n)]
    if track is not None:
        full.append(flags)
        parts.append(bytes([0])+number(1)+bytes([flags]))
        for row in columns:
            row.append(255)
    else:
        del full[index], parts[index]
        for row in columns:
            del row[index]
    members[PART] = number(len(full)+1)+part[4:5]+number(len(full))+full+b''.join(parts)+part[end:]
    members[LAYOUT] = layout[:6]+b''.join(columns)+layout[6+2*n:]

    # alphaTab and GP7 archives often have no individual GP8 score views.
    groups = root.findall('ScoreViews')
    require(len(groups) <= 1, reason)
    views = groups[0] if groups else []
    ids = [node.get('id', '') for node in views]
    require((not groups or len(ids) == n+1) and len(ids) == len(set(ids)) and
            all(re.fullmatch(r'0|[1-9][0-9]{0,8}', i) for i in ids) and
            all(v.tag == 'ScoreView' and set(v.attrib) == {'id'} and not len(v) for v in views), reason)
    for pattern in (VIEW, STYLE):
        existing = {k for k in members if k.startswith(pattern.split('{}')[0]) and k.endswith(pattern[-5:])}
        require(not existing or existing == {pattern.format(i) for i in ids}, reason)
    if not ids:
        return
    require(VIEW.format(ids[0]) in members, reason)
    if track is None:
        key = ids[index+1]
        views.remove(views[index+1])
        del members[VIEW.format(key)]
        members.pop(STYLE.format(key), None)
    else:
        key = str(max(map(int, ids))+1)
        ET.SubElement(views, 'ScoreView', id=key)
        members[VIEW.format(key)] = title(track.findtext('Name'))
        if STYLE.format(ids[1]) in members:
            # Reuse a style already in this score, never an external soundbank.
            members[STYLE.format(key)] = members[STYLE.format(ids[1])]
