// Print a client configuration without editing any settings on disk.
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const keys=['GP8_HOME','GP8_WORKSPACE','GP8_EXE','GP8_PYTHON','GP8_PWSH','GP8_FFMPEG','GP8_CACHE_EPOCH','GP8_DESKTOP','GP8_IDLE_WAIT_MS','GP8_CLOSE_EXPORT_FOLDER']
export function serverEntry(settings=process.env){
  const env=Object.fromEntries(keys.filter(k=>settings[k]).map(k=>[k,settings[k]]))
  return {command:process.execPath,args:[join(import.meta.dirname,'server.mjs')],env}
}

export function formatConfig(entry,toml){
  if(!toml) return JSON.stringify({mcpServers:{guitarpro:entry}},null,2)
  const {command,args,env}=entry
  return ['[mcp_servers.guitarpro]','command = '+JSON.stringify(command),'args = '+JSON.stringify(args),
    ...Object.entries(env).map(([key,value])=>'env.'+key+' = '+JSON.stringify(value))].join('\n')
}

if(process.argv[1]===fileURLToPath(import.meta.url))
  console.log(formatConfig(serverEntry(),process.argv.includes('--toml')))
