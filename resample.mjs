// Center a Blackman-windowed sinc on each output sample. The transition
// band straddles 90% of the new Nyquist frequency. Each phase has unit DC
// gain and no group delay. Bound the table for unusual, coprime rates.
function lowpass(from,to,radius){
  let a=from,b=to
  while(b) [a,b]=[b,a%b]
  const phases=Math.min(2048,to/a),kernels=[]
  const cutoff=.9*to/from
  return (samples,i)=>{
    const tick=i*from,base=Math.floor(tick/to)
    const phase=Math.round(tick%to*phases/to)
    let taps=kernels[phase]
    if(!taps){
      taps=kernels[phase]=new Float64Array(2*radius+1)
      let sum=0
      for(let j=0;j<taps.length;j++){
        const x=Math.PI*(j-radius-phase/phases)
        if(Math.abs(x)>Math.PI*radius) continue
        const window=.42+.5*Math.cos(x/radius)+.08*Math.cos(2*x/radius)
        taps[j]=window*(x===0?cutoff:Math.sin(x*cutoff)/x)
        sum+=taps[j]
      }
      for(let j=0;j<taps.length;j++) taps[j]/=sum
    }
    let value=0
    for(let j=0;j<taps.length;j++) value+=taps[j]*samples[base+j]
    return value
  }
}

// Input is unpadded mono, in PCM units or normalized floating point.
// Hold both endpoint values outside the clip. Never normalize or trim.
export function bandlimited(input,from,to){
  if(from===to) return input
  const radius=Math.ceil(32*from/to)
  const samples=new Float32Array(input.length+2*radius)
  samples.fill(input[0],0,radius)
  samples.set(input,radius)
  samples.fill(input.at(-1),radius+input.length)
  const sample=lowpass(from,to,radius)
  const out=new Float32Array(Math.max(1,Math.round(input.length*to/from)))
  for(let i=0;i<out.length;i++) out[i]=sample(samples,i)
  return out
}
