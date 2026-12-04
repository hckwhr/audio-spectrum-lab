/* Single-sided Welch PSD and digital filters. Also runs as a Web Worker. */
"use strict";
function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len *= 2) {
    const angle = (inverse ? 2 : -2) * Math.PI / len;
    const cr = Math.cos(angle), ci = Math.sin(angle);
    for (let start = 0; start < n; start += len) {
      let wr = 1, wi = 0;
      for (let a = start, b = start + len / 2; a < start + len / 2; a++, b++) {
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const next = wr * cr - wi * ci;
        wi = wi * cr + wr * ci; wr = next;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
function bessel(x) {
  let term = 1, sum = 1;
  for (let k = 1; term > 1e-14; k++) {
    term *= (x / (2*k)) ** 2; sum += term;
  }
  return sum;
}
function design(fs, type, stop, pass) {
  const hp = type === "highpass";
  if (!["highpass","lowpass"].includes(type) || ![pass,stop].every(v => Number.isFinite(v) && v > 0 && v < fs/2)
      || (hp ? pass <= stop : pass >= stop)) {
    throw Error(hp ? "高通要求 0 < 阻带边缘 < 通带边缘 < 24000 Hz。" : "低通要求 0 < 通带边缘 < 阻带边缘 < 24000 Hz。");
  }
  const wp = Math.tan(Math.PI*pass/fs), ws = Math.tan(Math.PI*stop/fs);
  const eps = 10**0.05 - 1;
  const order = 2*Math.ceil(Math.log(999/eps)/(4*Math.abs(Math.log(wp/ws))));
  const wc = wp * eps**((hp ? 1 : -1)/(2*order));
  const half = Math.ceil(47/(2*2.285*2*Math.PI*Math.abs(pass-stop)/fs));
  if (order > 80 || half > 32767) throw Error("过渡带太窄，请增大通带和阻带边缘的间距。");
  const sections = [];
  for (let k = 0; k < order/2; k++) {
    const invQ = 2*Math.cos(Math.PI*(2*k+1)/(2*order)), den = 1 + wc*invQ + wc*wc;
    const b = (hp ? 1 : wc*wc)/den;
    sections.push([b,(hp ? -2 : 2)*b,b,2*(wc*wc-1)/den,(1-wc*invQ+wc*wc)/den]);
  }
  const beta = 5.10226, norm = bessel(beta), fc = (pass+stop)/(2*fs);
  const taps = new Float64Array(2*half+1);
  let gain = 0;
  for (let j = -half; j <= half; j++) {
    const lp = j === 0 ? 2*fc : Math.sin(2*Math.PI*fc*j)/(Math.PI*j);
    taps[j+half] = (hp ? Number(j===0)-lp : lp)*bessel(beta*Math.sqrt(1-(j/half)**2))/norm;
    gain += taps[j+half]*(hp && j%2 ? -1 : 1);
  }
  for (let j = 0; j < taps.length; j++) taps[j] /= gain;
  return { sections, taps, order };
}
function applyIIR(x, sections) {
  const out = Float64Array.from(x);
  for (const [b0,b1,b2,a1,a2] of sections) {
    let z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = out[i], y = b0*v + z1;
      z1 = b1*v - a1*y + z2; z2 = b2*v - a2*y; out[i] = y;
    }
  }
  return out;
}
function applyFIR(x, taps) {
  const n = 2**Math.ceil(Math.log2(Math.max(4096,2*taps.length)));
  const block = n-taps.length+1, delay = (taps.length-1)/2;
  const hr = new Float64Array(n), hi = new Float64Array(n);
  hr.set(taps); fft(hr,hi);
  const out = new Float64Array(x.length);
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let start = 0; start < x.length; start += block) {
    re.fill(0); im.fill(0);
    const slice = x.subarray(start,start+block);
    re.set(slice); fft(re,im);
    for (let k = 0; k < n; k++) {
      const r = re[k]*hr[k]-im[k]*hi[k];
      im[k] = re[k]*hi[k]+im[k]*hr[k]; re[k] = r;
    }
    fft(re,im,true);
    const offset = start-delay;
    for (let j = Math.max(0,-offset); j < Math.min(slice.length+taps.length-1,x.length-offset); j++) out[j+offset] += re[j];
  }
  return out;
}
function measure(x, fs, n) {
  const bins = Math.min(1400,x.length), lo = new Float32Array(bins).fill(Infinity), hi = new Float32Array(bins).fill(-Infinity);
  for (let i = 0; i < x.length; i++) {
    const b = Math.floor(i*bins/x.length);
    lo[b] = Math.min(lo[b],x[i]); hi[b] = Math.max(hi[b],x[i]);
  }
  const psd = new Float64Array(n/2+1), re = new Float64Array(n), im = new Float64Array(n);
  const win = Float64Array.from({length:n}, (_,i) => .5-.5*Math.cos(2*Math.PI*i/(n-1)));
  const scale = fs*win.reduce((s,v)=>s+v*v,0);
  let frames = 0;
  for (let i = 0; i+n <= x.length; i += n/2) {
    for (let k = 0; k < n; k++) re[k] = x[i+k]*win[k];
    im.fill(0); fft(re,im); frames++;
    for (let k = 0; k < psd.length; k++) psd[k] += (re[k]**2+im[k]**2)*(k===0 || k===n/2 ? 1 : 2);
  }
  for (let k = 0; k < psd.length; k++) psd[k] /= frames*scale;
  return {lo,hi,psd};
}
function response(sections,taps,fs,stop,pass) {
  const n = 2**Math.ceil(Math.log2(Math.max(131072,taps.length)));
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(taps); fft(re,im);
  const hz=[], iir=[], fir=[];
  let last = 0;
  for (let i=0; i<=950; i++) {
    const k=Math.max(1,Math.round((n/2)**(i/950)));
    if(k!==last) hz.push(k*fs/n);
    last=k;
  }
  hz.push(stop,pass); hz.sort((a,b)=>a-b);
  for(const f of hz) {
    const w=2*Math.PI*f/fs, c=Math.cos(w), s=Math.sin(w), d=Math.cos(2*w), t=Math.sin(2*w);
    let gain=0;
    for(const [b0,b1,b2,a1,a2] of sections) {
      const num=Math.hypot(b0+b1*c+b2*d,b1*s+b2*t);
      const den=Math.hypot(1+a1*c+a2*d,a1*s+a2*t);
      gain+=20*Math.log10(Math.max(1e-15,num/den));
    }
    iir.push(gain);
    const k=Math.round(f*n/fs);
    let amp=Math.hypot(re[k],im[k]);
    if(f===stop || f===pass) {
      const mid=(taps.length-1)/2;
      amp=taps[mid];
      for(let j=1;j<=mid;j++) amp+=2*taps[mid+j]*Math.cos(w*j);
    }
    fir.push(20*Math.log10(Math.max(1e-15,Math.abs(amp))));
  }
  return {hz,iir,fir};
}
function analyze({channels,fs,type,stop,pass}) {
  const length=channels[0].length;
  if(length<4) throw Error("音频太短，至少需要 4 个采样点。");
  const {sections,taps,order}=design(fs,type,stop,pass);
  const n=2**Math.floor(Math.log2(Math.min(8192,length))), series=[];
  for (const x of channels) {
    for (let j=0;j<3;j++) {
      const y = j===0 ? x : j===1 ? applyIIR(x,sections) : applyFIR(x,taps);
      const m=measure(y,fs,n);
      if(!series[j]) series[j]=m;
      else {
        const a=series[j];
        for(let k=0;k<a.lo.length;k++) {
          a.lo[k]=Math.min(a.lo[k],m.lo[k]); a.hi[k]=Math.max(a.hi[k],m.hi[k]);
        }
        for(let k=0;k<a.psd.length;k++) a.psd[k]+=m.psd[k];
      }
    }
  }
  for(const a of series) {
    for(let k=0;k<a.psd.length;k++) a.psd[k]/=channels.length;
    let blocked=0,passed=0;
    a.psd.forEach((p,k)=>{
      const f=k*fs/n;
      if(type==="highpass" ? f<stop : f>=stop) blocked+=p*fs/n;
      if(type==="highpass" ? f>=pass : f<=pass) passed+=p*fs/n;
    });
    a.bands=[blocked,passed];
  }
  return {fs,n,length,channelCount:channels.length,type,stop,pass,order,tapCount:taps.length,
    series,response:response(sections,taps,fs,stop,pass)};
}
if(typeof WorkerGlobalScope!=="undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage=({data})=>{
    try {self.postMessage({result:analyze(data)});}
    catch(e) {self.postMessage({error:e.message});}
  };
}
if(typeof module!=="undefined" && module.exports) module.exports={analyze,design,applyFIR,applyIIR};
