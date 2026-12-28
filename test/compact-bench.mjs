// Manual acceptance: node test/compact-bench.mjs [path to built peer]
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {load} from '../score.mjs'
import {hash} from '../jobs.mjs'
const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-bench-'))
process.env.GP8_HOME=home
process.env.GP8_DESKTOP='offline'
const {run}=await import('../engine.mjs')
const peer=process.argv[2]?new Client({name:'bench',version:'1.0'}):null
const pct=(arr,q)=>Math.round(arr.toSorted((a,b)=>a-b)[Math.floor(q*arr.length)]*100)/100
const size=v=>fs.statSync(v.files.gp).size+fs.statSync(v.files.manifest).size
try{
  if(peer) await peer.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(process.argv[2],'dist/server.mjs'),'--root',home]}))
  for(const bars of [2,256]){
    const base=await run('gp_build',{score:{title:'Probe',bpm:120,tracks:[{name:'String',bars:[':1 5.1',...Array(bars-1).fill(':1 r')]}]}})
    const last=[]
    for(const compact of [false,true]){
      let historyBytes=size(base),gpHistoryBytes=fs.statSync(base.files.gp).size,v=base
      const timings=[]
      for(let i=0;i<=100;i++){
        if(i){
          const start=performance.now()
          v=await run('gp_patch',{ref:v.id,expectedSha256:v.sha256,compact,edits:[{op:'replaceNote',track:1,staff:1,bar:1,voice:1,beat:1,string:1,fret:i%2?6:5}]})
          timings.push(performance.now()-start)
          if(compact) assert.equal(v.compaction.removed,4)
          historyBytes+=size(v)
          gpHistoryBytes+=fs.statSync(v.files.gp).size
        }
        if(![0,1,10,30,100].includes(i)) continue
        const bytes=fs.readFileSync(v.files.gp)
        const {compaction:{after:g}}=await run('gp_compact',{ref:v.id,dryRun:true})
        assert.equal(g.types.Note.reachable,1)
        assert.equal(g.types.Note.total,compact?1:i+1)
        const reads=[]
        for(let j=0;j<12;j++){
          const t=performance.now()
          assert.equal(load(bytes).masterBars.length,bars)
          if(j) reads.push(performance.now()-t)
        }
        console.log(JSON.stringify({bars,compact,n:i,gp:bytes.length,xml:g.xmlBytes,liveNotes:g.types.Note.reachable,notes:g.types.Note.total,definitions:Object.values(g.types).map(x=>x.total),
          gpHistoryBytes,historyBytes,audioBytes:0,readP50ms:pct(reads,.5),readP95ms:pct(reads,.95),
          patchP50ms:i?pct(timings,.5):null,patchP95ms:i?pct(timings,.95):null,processPeakKiB:process.resourceUsage().maxRSS}))
      }
      last.push(v)
    }
    assert.equal(hash(fs.readFileSync(base.files.gp)),base.sha256)
    const diff=await run('gp_compare',{ref:last[0].id,other:last[1].id})
    assert.equal(diff.changedCount,0)
    const check=await run('gp_compare',{ref:base.id,other:last[1].id})
    assert.equal(check.changedCount,0)
    const sha=[]
    for(const v of last){
      const ref=v.id
      const inspect=await run('gp_inspect',{ref,count:2,start:1,timing:true})
      assert.equal(inspect.detail[0].voices[0].beats[0].notes[0].fret,5)
      const audit=await run('gp_audit',{ref,startBar:1,scaleMm:648,limit:100})
      if(bars===2) sha.push((await run('gp_render',{ref,mode:'preview',cache:'refresh'})).sha256)
      if(peer){
        const r=await peer.callTool({name:'score_read',arguments:{path:'output/'+ref+'.gp',count:2}})
        assert.ok(!r.isError,r.content[0].text)
        assert.match(JSON.stringify(r.structuredContent??JSON.parse(r.content[0].text)),/"fret":5/)
      }
      console.log(JSON.stringify({bars,id:ref,auditIssues:audit.issues.length,peerRead:!!peer,changed:diff.changedCount}))
    }
    if(bars===2) assert.equal(sha[0],sha[1])
  }
}finally{
  await peer?.close()
  fs.rmSync(home,{recursive:true,force:true})
}
