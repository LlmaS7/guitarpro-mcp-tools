"""Preflight ZIP/GPIF and patch selected existing text nodes without rebuilding the score."""
import json, io, sys, zipfile, xml.parsers.expat as expat
from xml.sax.saxutils import escape

import re, xml.etree.ElementTree as ET

def mixer(data, spans, changes):
    # Expat has already rejected DTDs and excessive nesting. Use ElementTree
    # only for lookups, never for serialization of the user's document.
    root=ET.fromstring(data)
    tracks=root.findall('./Tracks/Track')
    ids=[t.get('id') for t in tracks]
    order=root.findtext('./MasterTrack/Tracks','').split()
    indices={key:i for i,key in enumerate(ids)}
    if None in indices or len(indices)!=len(ids) or sorted(order)!=sorted(ids):
        raise ValueError('Ambiguous track order')
    rows=[]
    edits=[]
    pending={}
    for change in changes.get('mix',[]):
        i=change['track']
        if not 1<=i<=len(order) or i in pending or len(change)<2:
            raise ValueError('Invalid, duplicate or empty mix edit')
        pending[i]=change
    for i,track_id in enumerate(order,1):
        index=indices[track_id]
        track=tracks[index]
        strip=track.find('RSE/ChannelStrip')
        params=strip.findtext('Parameters','').split() if strip is not None else []
        supported=strip is not None and strip.get('version')=='E56' and len(params)==16
        if changes.get('readMix'):
            sounds=[dict(name=s.findtext('Name'),path=s.findtext('Path'),role=s.findtext('Role'),
                         program=s.findtext('MIDI/Program')) for s in track.findall('Sounds/Sound')]
            refs=[a.findtext('Value') for a in track.findall('Automations/Automation') if a.findtext('Type')=='Sound']
            rows.append(dict(track=i,name=track.findtext('Name'),engine=track.findtext('AudioEngineState'),
                             pan=float(params[11])*16 if supported else None,
                             volume=float(params[12])*16 if supported else None,
                             sounds=sounds,soundReferences=refs))
        if i in pending:
            if not supported:
                raise ValueError('Expected E56 strip with 16 parameters')
            a,b=spans['strip'+str(index+1)]
            raw=data[a:b]
            tokens=list(re.finditer(rb'\S+',raw))
            if [m.group().decode() for m in tokens]!=params:
                raise ValueError('Expected plain channel parameters')
            for field,pos in [('pan',11),('volume',12)]:
                if field in pending[i]:
                    token=tokens[pos]
                    edits.append((a+token.start(),a+token.end(),str(pending[i][field]/16).encode()))
    if changes.get('readMix'):
        result=json.dumps(rows,allow_nan=False).encode()
        if len(result)>48000:
            raise ValueError('Mix report exceeds 48 KB')
        return result
    return edits

def process(raw, changes):
    src=zipfile.ZipFile(io.BytesIO(raw))
    names=src.namelist()
    if len(names)>1024 or len(set(names))!=len(names) or sum(i.file_size for i in src.infolist())>64*1024**2:
        raise ValueError('Unexpected archive size or duplicate entries')
    name='Content/score.gpif'
    data=src.read(name)
    if len(data)>24*1024**2 or b'\0' in data:
        raise ValueError('Expected UTF-8 GPIF up to 24 MiB')
    data.decode('utf8')
    parser=expat.ParserCreate()
    stack=[]
    spans={}
    track=0
    def reject(*args):
        raise ValueError('DTD disabled')
    parser.StartDoctypeDeclHandler=reject
    def start(tag,attrs):
        nonlocal track
        stack.append((tag,parser.CurrentByteIndex))
        if len(stack)>128:
            raise ValueError('XML too deep')
        if [x[0] for x in stack]==['GPIF','Tracks','Track']:
            track+=1
    def end(tag):
        p='/'.join(x[0] for x in stack)
        _,pos=stack.pop()
        key={'GPIF/Score/Title':'title','GPIF/Score/Artist':'artist','GPIF/Score/Album':'album',
             'GPIF/Tracks/Track/RSE/ChannelStrip/Parameters':'strip'+str(track),
             'GPIF/Tracks/Track/Name':'track'+str(track)}.get(p)
        if key and (not key.startswith('strip') or 'mix' in changes):
            if key in spans:
                raise ValueError('Duplicate field '+key)
            a=data.index(b'>',pos)+1
            b=parser.CurrentByteIndex
            spans[key]=(a,b) if data[a-2:a]!=b'/>' else (pos,a,tag)
    parser.StartElementHandler=start
    parser.EndElementHandler=end
    parser.Parse(data,True)
    if not changes:
        return b'OK'
    edits=[]
    if 'mix' in changes or 'readMix' in changes:
        edits=mixer(data,spans,changes)
        if isinstance(edits,bytes):
            return edits
        changes={}
    for k,v in changes.items():
        if k not in spans:
            raise ValueError('Missing GPIF field '+k)
        a,b,*tag=spans[k]
        val=escape(v)
        if tag:
            val=f'<{tag[0]}>{val}</{tag[0]}>'
        edits.append((a,b,val.encode()))
    for a,b,val in sorted(edits,reverse=True):
        data=data[:a]+val+data[b:]
    expat.ParserCreate().Parse(data,True)
    out=io.BytesIO()
    with zipfile.ZipFile(out,'w') as dst:
        dst.comment=src.comment
        for item in src.infolist():
            dst.writestr(item,data if item.filename==name else src.read(item))
    return out.getvalue()

if __name__=='__main__':
    try:
        changes=json.loads(sys.stdin.buffer.readline())
        sys.stdout.buffer.write(process(sys.stdin.buffer.read(),changes))
    except Exception as exc:
        sys.exit(str(exc))
