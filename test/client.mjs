import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import path from 'node:path'
import pkg from '../package.json' with {type:'json'}
export async function connect(home){
  const c=new Client({name:'acceptance',version:pkg.version})
  await c.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(import.meta.dirname,'../server.mjs')],env:{...process.env,GP8_HOME:home}}))
  return {c,call:async(name,args={})=>{
    const r=await c.callTool({name,arguments:args})
    if(r.isError) throw Error(r.content[0].text)
    return r.structuredContent
  }}
}
if(process.argv[1]===path.join(import.meta.dirname,'client.mjs')){
  const {c,call}=await connect(process.argv.slice(2).find(a=>!a.startsWith('--'))||process.env.GP8_HOME||path.resolve(import.meta.dirname,'..'))
  try{
    const tools=(await c.listTools()).tools
    if(tools.length!==15) throw Error('Expected 15 MCP tools')
    const status=await call('gp_status')
    console.log(tools.map(t=>t.name),status)
    if(!status.python) throw Error('Set GP8_PYTHON to a Python 3 executable')
    await call('gp_build',{score:{title:'Check',bpm:120,tracks:[{name:'Silent',bars:[':1 r']}]},dryRun:true})
    console.log('MCP handshake and silent round trip passed.')
    if(process.argv.includes('--launch')){
      console.log(await call('gp_build',{score:{title:'Silent GP8 check',bpm:120,tracks:[{name:'Silent',bars:[':1 r']}]},svg:true,open:true}))
    }
  }finally{await c.close()}
}
