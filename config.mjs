// Print a client configuration without editing any settings on disk.
import {join} from 'node:path'
const command=process.execPath
const args=[join(import.meta.dirname,'server.mjs')]
const env=Object.fromEntries(['GP8_HOME','GP8_WORKSPACE','GP8_EXE','GP8_PYTHON','GP8_PWSH','GP8_FFMPEG','GP8_CACHE_EPOCH','GP8_DESKTOP','GP8_IDLE_WAIT_MS','GP8_CLOSE_EXPORT_FOLDER']
  .filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
if(process.argv.includes('--toml')){
  console.log('[mcp_servers.guitarpro]')
  console.log('command = '+JSON.stringify(command))
  console.log('args = '+JSON.stringify(args))
  for(const [key,value] of Object.entries(env)) console.log('env.'+key+' = '+JSON.stringify(value))
}else console.log(JSON.stringify({mcpServers:{guitarpro:{command,args,env}}},null,2))
