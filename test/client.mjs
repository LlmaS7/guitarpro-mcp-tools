import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import path from 'node:path'
import pkg from '../package.json' with {type:'json'}
import {serverEntry} from '../config.mjs'

export async function connect(home,entry=serverEntry()){
  const c=new Client({name:'acceptance',version:pkg.version})
  const env={...process.env,...entry.env}
  if(home) env.GP8_HOME=home
  await c.connect(new StdioClientTransport({...entry,env}))
  return {c,call:async(name,args={})=>{
    const r=await c.callTool({name,arguments:args})
    if(r.isError) throw Error(r.content[0].text)
    return r.structuredContent
  }}
}
export async function checkServer({home,entry,launch=false,verbose=false}={}){
  const {c,call}=await connect(home,entry)
  try{
    const tools=(await c.listTools()).tools
    for(const name of ['gp_build','gp_render_start','gp_recover','gp_audition','gp_audio_compare','gp_patch','gp_audit','gp_playability','gp_variation_test',
      'gp_instruments','gp_structure','gp_reference','gp_backing','gp_write_voice','gp_compact','gp_replay']){
      if(!tools.some(t=>t.name===name)) throw Error('Missing MCP tool '+name)
    }
    const status=await call('gp_status')
    if(verbose) console.log(tools.map(t=>t.name),status)
    if(status.version!==pkg.version) throw Error('Unexpected server version '+status.version)
    const python=status.python?.match(/^Python 3\.(\d+)/)
    if(!python||Number(python[1])<11) throw Error('Python 3.11+ required. Set GP8_PYTHON to its executable or run npm run setup.')
    await call('gp_build',{score:{title:'Check',bpm:120,tracks:[{name:'Silent',bars:[':1 r']}]},dryRun:true})
    if(launch){
      console.log(await call('gp_build',{score:{title:'Silent GP8 check',bpm:120,tracks:[{name:'Silent',bars:[':1 r']}]},svg:true,open:true}))
    }
    return {status,count:tools.length}
  }finally{await c.close()}
}

if(process.argv[1]===path.join(import.meta.dirname,'client.mjs')){
  const args=process.argv.slice(2)
  try{
    const {status,count}=await checkServer({home:args.find(a=>!a.startsWith('--')),launch:args.includes('--launch'),verbose:args.includes('--verbose')})
    console.log('OK · Guitar Pro MCP '+status.version+' · '+count+' tools · '+status.python)
    console.log('MCP handshake and silent round trip passed.')
    console.log('Test workspace ('+status.workspaceOrigin+'): '+status.workspace)
    console.log('Run gp_status in your client to confirm its inbox and output.')
  }catch(err){
    console.error('Check failed: '+err.message)
    process.exitCode=1
  }
}
