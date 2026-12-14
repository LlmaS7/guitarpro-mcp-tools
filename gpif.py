"""Preflight ZIP/GPIF and patch selected existing text nodes without rebuilding the score."""
import json, io, sys, zipfile, xml.parsers.expat as expat
from xml.sax.saxutils import escape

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
             'GPIF/Tracks/Track/Name':'track'+str(track)}.get(p)
        if key:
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
