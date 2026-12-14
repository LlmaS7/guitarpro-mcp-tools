import {run} from './engine.mjs'
process.once('message',async ({name,args})=>{
  try{process.send({data:await run(name,args)})}
  catch(e){process.send({error:e.message||String(e)})}
  finally{process.disconnect()}
})
