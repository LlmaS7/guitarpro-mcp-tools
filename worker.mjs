import {run} from './engine.mjs'
process.once('message',async ({name,args})=>{
  let response
  try{response={data:await run(name,args)}}
  catch(e){response={error:e.message||String(e)}}
  process.send(response,()=>process.disconnect())
})
