"use strict";
const $ = id => document.getElementById(id);
const fs = 48000;
const labels = ["原始","IIR","FIR"];
const plotNames = {time:"时域波形",spectrum:"原始功率谱",response:"滤波器幅频响应",compare:"滤波前后对比"};
let source, result, worker, revision=0;
function message(text,error=false) {
  $("status").textContent=text; $("status").classList.toggle("error",error);
}
function reset() {
  revision++;
  if(worker) worker.terminate();
  worker=null; result=null;
  for(const id of Object.keys(plotNames)) {
    const cv=$(id); cv.getContext("2d").clearRect(0,0,cv.width,cv.height);
  }
  $("dur").textContent=$("ch").textContent=$("fft").textContent="—";
  $("design").textContent="巴特沃思 IIR 与凯泽窗 FIR";
  $("bands").replaceChildren();
  document.querySelectorAll(".save,#exportAll").forEach(b=>b.disabled=true);
  return revision;
}
function demo() {
  const channel=new Float32Array(5*fs);
  for(let i=0;i<channel.length;i++) {
    const t=i/fs, beat=Math.floor(t*3), phase=t*3-beat;
    const hz=[330,392,494,392,440,349][beat%6];
    const env=Math.min(1,phase*18)*Math.exp(-3*phase);
    channel[i]=.38*env*(Math.sin(2*Math.PI*hz*t)+.29*Math.sin(4*Math.PI*hz*t))+.08*Math.sin(2*Math.PI*50*t);
  }
  source={name:"合成演示信号",channels:[channel]};
  $("source").textContent=source.name; $("file").value=""; run();
}
async function loadFile(file) {
  if(!file) return;
  const ticket=reset();
  source=null; $("source").textContent=file.name;
  message("正在解码音频…");
  try {
    const audio=new OfflineAudioContext(1,1,fs);
    const decoded=await audio.decodeAudioData(await file.arrayBuffer());
    if(ticket!==revision) return;
    source={name:file.name,channels:Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i))};
    run();
  } catch(e) {
    if(ticket===revision) message("无法解码这个文件。可转换为 WAV 或 MP3 后再选一次。",true);
  }
}
async function run() {
  if(!source) return;
  const ticket=reset();
  const options={channels:source.channels,fs,type:$("type").value,stop:$("stop").valueAsNumber,pass:$("pass").valueAsNumber};
  message("正在计算波形、功率谱和滤波结果…");
  try {
    let output;
    if(location.protocol==="file:" || typeof Worker==="undefined") {
      await new Promise(resolve=>setTimeout(resolve,30));
      if(ticket!==revision) return;
      output=analyze(options);
    } else {
      worker=new Worker("dsp.js");
      output=await new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>data.error ? reject(Error(data.error)) : resolve(data.result);
        worker.onerror=e=>reject(Error(e.message || "计算线程未能启动。"));
        worker.postMessage(options);
      });
    }
    if(ticket!==revision) return;
    result=output;
    $("dur").textContent=(result.length/fs).toFixed(2)+" s";
    $("ch").textContent=result.channelCount; $("fft").textContent=result.n;
    $("design").textContent="巴特沃思 IIR "+result.order+" 阶 · 凯泽窗 FIR "+(result.tapCount-1)+" 阶";
    const hp=result.type==="highpass";
    [hp?"低于 "+result.stop+" Hz":"从 "+result.stop+" Hz 起",hp?"从 "+result.pass+" Hz 起":"至 "+result.pass+" Hz"].forEach((range,i)=>{
      const row=$("bands").insertRow();
      row.insertCell().textContent=(i?"通带 · ":"阻带 · ")+range;
      result.series.forEach(s=>row.insertCell().textContent=s.bands[i]>0 ? (10*Math.log10(s.bands[i])).toFixed(2) : "−∞");
    });
    redraw();
    document.querySelectorAll(".save,#exportAll").forEach(b=>b.disabled=false);
    message("已完成 · "+(hp?"高通":"低通")+"，阻带边缘 "+result.stop+" Hz，通带边缘 "+result.pass+" Hz。");
  } catch(e) {if(ticket===revision) message(e.message,true);}
  finally {if(ticket===revision && worker) {worker.terminate(); worker=null;}}
}
function plot(id,cv,width,ratio=1) {
  const colors = [$("originalColor").value, $("iirColor").value, $("firColor").value];
  const compact=width<540, compare=id==="compare";
  const h=compare ? (compact?800:515) : (compact?200:205);
  cv.width=Math.round(width*ratio); cv.height=Math.round(h*ratio);
  const ctx=cv.getContext("2d");
  ctx.scale(ratio,ratio); ctx.fillStyle="white"; ctx.fillRect(0,0,width,h);
  const duration=result.length/fs, hz=result.response.hz;
  const maxAmp=Math.max(.001,...result.series.flatMap(s=>[Math.max(...s.hi),-Math.min(...s.lo)]));
  const maxPSD=Math.max(...result.series.map(s=>Math.max(...s.psd)));
  const top=Math.max(-100,Math.ceil(10*Math.log10(maxPSD||1e-10)/10)*10);
  function text(str,x,y,color="#526a6c",align="left",size=10,bold=false) {
    ctx.fillStyle=color; ctx.textAlign=align; ctx.font=(bold?"600 ":"")+size+'px "Microsoft YaHei",Arial,sans-serif';
    ctx.fillText(str,x,y);
  }
  function line(x1,y1,x2,y2,color,dash=[]) {
    ctx.beginPath();ctx.setLineDash(dash);ctx.strokeStyle=color;ctx.lineWidth=1;
    ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.setLineDash([]);
  }
  function axes(box,kind,label) {
    const [x,y,w,height]=box;
    const left=x+49,right=x+w-12,up=y+22,down=y+height-24;
    const time=kind==="time", resp=kind==="response";
    const minHz=Math.max(.1,Math.min(10,(resp?Math.min(result.stop,result.pass)/3:fs/result.n)));
    const minY=time?-maxAmp:resp?-90:top-100, maxY=time?maxAmp:resp?4:top;
    const X=v=>left+(right-left)*(time?v/duration:Math.log(v/minHz)/Math.log(fs/2/minHz));
    const Y=v=>down-(down-up)*(v-minY)/(maxY-minY);
    text(label|| (time?"幅度（FS）":resp?"增益（dB）":"功率谱密度（dBFS/Hz）"),left,y+13,"#2a4347","left",11,true);
    ctx.fillStyle="#f7faf8";ctx.fillRect(left,up,right-left,down-up);
    const ys=time?[-maxAmp,0,maxAmp]:resp?[-90,-60,-30,0]:[top-100,top-75,top-50,top-25,top];
    for(const v of ys) {
      line(left,Y(v),right,Y(v),"#dce6e1");
      text(time?Number(v.toPrecision(2)).toString():String(v),left-5,Y(v)+3,"#526a6c","right");
    }
    const ticks=time ? Array.from({length:5},(_,i)=>i*duration/4) : [1,10,100,1000,10000,24000].filter(v=>v>=minHz);
    for(const v of ticks) {
      line(X(v),up,X(v),down,"#e1e9e5");
      text(time?Number(v.toPrecision(3)).toString():v>=1000?v/1000+"k":String(v),X(v),down+13,"#526a6c",v===ticks.at(-1)?"right":"center");
    }
    text(time?"时间 / s":"频率 / Hz",right,y+13,"#526a6c","right");
    return {left,right,up,down,X,Y,minHz};
  }
  function drawWave(box,index,tag) {
    const a=axes(box,"time",tag), m=result.series[index], count=m.lo.length;
    ctx.fillStyle=colors[index];ctx.beginPath();
    for(let i=0;i<count;i++){const x=a.left+i*(a.right-a.left)/(count-1);if(i===0)ctx.moveTo(x,a.Y(m.hi[i]));else ctx.lineTo(x,a.Y(m.hi[i]));}
    for(let i=count-1;i>=0;i--)ctx.lineTo(a.left+i*(a.right-a.left)/(count-1),a.Y(m.lo[i]));
    ctx.closePath();ctx.fill();ctx.strokeStyle=colors[index];ctx.lineWidth=.7;ctx.stroke();
  }
  function curve(a,x,y,color) {
    ctx.save();ctx.beginPath();ctx.rect(a.left,a.up,a.right-a.left,a.down-a.up);ctx.clip();
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=1.5;
    let started=false;
    for(let i=0;i<x.length;i++){
      if(x[i]<a.minHz)continue;
      if(!started){ctx.moveTo(a.X(x[i]),a.Y(y[i]));started=true;}else ctx.lineTo(a.X(x[i]),a.Y(y[i]));
    }
    ctx.stroke();ctx.restore();
  }
  function drawSpectrum(box,index,tag) {
    const a=axes(box,"spectrum",tag), p=result.series[index].psd;
    curve(a,p.map((_,i)=>i*fs/result.n),p.map(v=>10*Math.log10(Math.max(v,1e-30))),colors[index]);
  }
  const area=[0,0,width,h];
  if(id==="time") drawWave(area,0);
  if(id==="spectrum") drawSpectrum(area,0);
  if(id==="response") {
    const a=axes([0,16,width,h-16],"response");
    text("● IIR",a.left,12,colors[1]);text("● FIR",a.left+48,12,colors[2]);
    for(const edge of [result.stop,result.pass])line(a.X(edge),a.up,a.X(edge),a.down,"#829a91",[3,3]);
    curve(a,hz,result.response.iir,colors[1]);curve(a,hz,result.response.fir,colors[2]);
  }
  if(compare) {
    for(let i=0;i<3;i++){
      const y=i*h/3,w=compact?width:width/2, ph=h/(compact?6:3);
      drawWave([0,y,w,ph],i,labels[i]+" · 幅度（FS）");
      drawSpectrum([compact?0:w,compact?y+ph:y,w,ph],i,labels[i]+" · 功率谱（dBFS/Hz）");
    }
  }
  return h;
}
function redraw() {
  if(!result) return;
  for(const id of Object.keys(plotNames)) {
    const cv=$(id);
    plot(id,cv,cv.getBoundingClientRect().width || 700,Math.min(2,devicePixelRatio||1));
  }
}
function download(ids) {
  if(!result) return;
  const w=1200;
  const sections=ids.map(id=>{
    const cv=document.createElement("canvas");const h=plot(id,cv,w-64,1);
    return {cv,h,title:plotNames[id]};
  });
  const sheet=document.createElement("canvas");sheet.width=w;sheet.height=90+sections.reduce((s,p)=>s+p.h+56,0);
  const c=sheet.getContext("2d");
  c.fillStyle="white";c.fillRect(0,0,sheet.width,sheet.height);
  c.fillStyle="#153e3c";c.font='bold 24px "Microsoft YaHei",sans-serif';c.fillText(source.name,32,36,w-64);
  c.font='15px "Microsoft YaHei",sans-serif';c.fillText("48 kHz  ·  FFT "+result.n+"  ·  "+
    (result.type==="highpass"?"高通":"低通")+"  ·  阻带边缘 "+result.stop+" Hz  ·  通带边缘 "+result.pass+" Hz",32,65);
  let y=90;
  for(const p of sections){
    c.fillStyle="#153e3c";c.font='bold 20px "Microsoft YaHei",sans-serif';c.fillText(p.title,32,y+20);
    c.drawImage(p.cv,32,y+32);y+=p.h+56;
  }
  const name=source.name+"-"+(ids.length===1?plotNames[ids[0]]:"谱分析图表")+".png";
  sheet.toBlob(blob=>{
    if(!blob){message("图表导出失败，请重试。",true);return;}
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  },"image/png");
}
$("file").addEventListener("change",e=>loadFile(e.target.files[0]));
const drop=$("drop");
drop.addEventListener("dragover",e=>{e.preventDefault();drop.classList.add("over");});
drop.addEventListener("dragleave",()=>drop.classList.remove("over"));
drop.addEventListener("drop",e=>{e.preventDefault();drop.classList.remove("over");loadFile(e.dataTransfer.files[0]);});
$("type").addEventListener("change",()=>{
  const hp=$("type").value==="highpass";$("stop").value=hp?80:6000;$("pass").value=hp?170:4000;
});
$("form").addEventListener("input",()=>{if(result)message("参数已修改，点击「应用参数并分析」更新当前图表。");});
$("form").addEventListener("submit",e=>{e.preventDefault();run();});
$("demo").addEventListener("click",demo);
$("palette").addEventListener("input",redraw);
$("exportAll").addEventListener("click",()=>download(Object.keys(plotNames)));
document.querySelectorAll(".save").forEach(b=>b.addEventListener("click",()=>download([b.dataset.plot])));
let resizeTimer;
window.addEventListener("resize",()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(redraw,100);});
demo();
