import {run} from './engine.mjs'
process.once('message',async ({name,args,proof})=>{
  let response
  try{response={data:await run(name,args,proof)}}
  catch(e){response={error:e.message||String(e),diagnostic:e.diagnostic,proof:e.proof}}
  process.send(response,()=>process.disconnect())
})
