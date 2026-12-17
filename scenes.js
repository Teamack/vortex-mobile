'use strict';
// Render on a separate canvas so the original scope modes retain their 2D context.
window.vortexScenes = (() => {
  let canvas = document.getElementById('scene');
  const panel = document.getElementById('vizPanel');
  const modes = ["horizon","tunnel","aurora","plasma","road","bloom","nebula","chrome","cathedral"];
  let gl, program, failed = false;
  const fragment = `
  precision highp float;
  uniform vec2 size;
  uniform float time,bass,mid,high,hit,mode;
  float hash(vec2 p) { return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5453); }
  float noise(vec2 p) {
    vec2 f=fract(p),i=floor(p); f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
               mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
  }
  float cloud(vec2 p) {
    float s=0., a=.55;
    for(int i=0;i<5;i++){s+=a*noise(p);p=mat2(1.7,1.1,-1.1,1.7)*p+7.;a*=.48;}
    return s;
  }
  float beam(float x,float w){return w/(abs(x)+w);}
  void main(){
    vec2 p=(2.*gl_FragCoord.xy-size)/min(size.x,size.y);
    p/=1.+.13*hit+.08*bass;
    float t=time,r=max(.001,length(p)),a=atan(p.y,p.x);
    vec3 violet=vec3(.48,.11,1.), ice=vec3(.045,.9,1.), gold=vec3(1.,.32,.08);
    vec3 c=vec3(.008,.006,.035);
    vec2 sky=p*90.+vec2(t*.45,0.);
    float star=hash(floor(sky));
    c+=step(.989,star)*pow(max(0.,1.-length(fract(sky)-.5)*2.),5.)*(.6+high+sin(t*2.+star*700.)*.5);
    if(mode<.5){
      float edge=.33+.07*bass;
      float d=r-edge;
      vec2 q=vec2(cos(a-t*.28+2./(r+.3)),sin(a-t*.28+2./(r+.3)));
      float dust=cloud(q*3.+r*5.);
      c+=violet*dust*dust*exp(-abs(d)*2.)*2.;
      float y=p.y+.19*p.x;
      float arc=y-.27*exp(-p.x*p.x*6.);
      float band=beam(arc,.018+.018*mid)*exp(-abs(p.x)*.82);
      c+=mix(gold,violet,clamp(.5+p.x,0.,1.))*band*(1.+3.*dust);
      c*=smoothstep(-.006,.002,d);
      c+=(gold+vec3(.5,.25,.2))*beam(d,.007+.009*bass)*(1.+mid);
      c+=vec3(1.,.68,.36)*beam(y+.07*exp(-p.x*p.x*8.),.009)*exp(-p.x*p.x)*(1.-smoothstep(-.1,.12,y-.14));
    } else if(mode<1.5){
      float z=1./(r+.035);
      float u=a+.65*sin(z*.7+t*.45)+t*.23;
      float ring=abs(fract(z*1.55-t*1.35)-.5);
      float rail=abs(sin(8.*u));
      vec3 hue=mix(ice,violet,.5+.5*cos(u*3.+z+t));
      c+=hue*(beam(ring,.025+.03*bass)+beam(rail,.035+.06*mid))*smoothstep(.03,.55,r)*1.6;
      c+=ice*beam(r,.028+.04*bass);
    } else if(mode<2.5){
      for(int i=0;i<5;i++){
        float n=float(i);
        float x=p.x*.95+n*5.+t*.13;
        float y=p.y+.36-.145*n+.23*sin(x*2.1+t*.4)+(.3+mid*.25)*cloud(vec2(x*2.,t*.17));
        float curtain=noise(vec2(x*62.,t*.8))*.75+.3;
        c+=mix(ice,violet,n*.24)*curtain*exp(-abs(y)*(y>0.?3.:28.))*(.6+bass);
      }
      c*=smoothstep(-.84,-.82,p.y-.3*cloud(vec2(p.x*4.,4.)));
    } else if(mode<3.5){
      // Plasma filaments on concentric rotating fields.
      for(int k=0;k<6;k++){
        float j=float(k),u=a+t*.13+j*.85;
        vec2 q=vec2(cos(u),sin(u));
        float d=r-.36-.042*j-.17*bass-.28*(cloud(q*3.+vec2(t*.6,j))-.5);
        c+=mix(ice,violet,j/5.)*beam(d,.004+high*.009)*(.7+mid);
      }
      c+=violet*.05/(r*r+.03);
    } else if(mode<4.5){
      // Perspective road and horizon.
      float y=p.y+.14;
      if(y<0.){
        float z=1./max(.001,-y);
        float x=p.x*z+.3*sin(t*.4+z*.4);
        float stripe=beam(abs(x)-1.25,.026);
        float grid=beam(fract(z*.6-t*1.65)-.5,.024)+beam(fract(x)-.5,.018);
        c+=violet*grid*.8+ice*stripe*(1.+bass*3.);
        c*=smoothstep(.0,.15,-y);
      }else{
        float d=length(vec2(p.x,y-.3));
        c+=mix(vec3(1.,.03,.52),gold,clamp(y*2.,0.,1.))*
          ((1.-smoothstep(.35,.36,d-.04*bass))*step(.12,fract(y*20.+t*.16))+.12/(.16+d));
        float mountain=abs(p.x)*.34*cloud(vec2(p.x*5.+.08*t,3.));
        c*=smoothstep(mountain,mountain+.01,y);
        c+=ice*beam(y-mountain,.003);
      }
    } else if(mode<5.5){
      // Polar folding with depth-dependent bloom.
      vec2 v=p;
      for(int k=0;k<6;k++){
        float j=float(k);
        v=abs(fract(v*1.32+.5)-.5);
        v=mat2(.8,.6,-.6,.8)*v;
        float line=sin(length(v)*12.-t*.7-j*.4+mid);
        c+=beam(line,.018+high*.015)*(.4+.5*cos(vec3(0.,2.,4.)+j*.8+t*.25))*exp(-r*.7);
      }
    } else if(mode<6.5){
      vec2 v=p*.85;
      float f=cloud(v+vec2(.14*t,sin(t*.2)));
      float g=cloud(v*2.+vec2(f*2.,t*.14));
      c+=violet*pow(g,2.)*2.+ice*pow(f,4.)*(2.+bass*4.);
      c+=gold*beam(g-.6,.008+high*.025)*f;
    } else if(mode<7.5){
      float rad=.67+.065*bass+.05*sin(a*4.+t)+.03*cos(a*7.-t*.68);
      if(r<rad){
        vec3 n=normalize(vec3(p/rad,sqrt(max(.0,1.-r*r/(rad*rad)))));
        vec2 uv=reflect(vec3(0.,0.,-1.),n).xy;
        float h=uv.y+.2*sin(uv.x*5.+t)+mid*.2;
        c=vec3(.08,.11,.18)+mix(ice,violet,.5+.5*uv.x)*(.25+.35*sin(h*6.));
        c+=vec3(1.)*(beam(h-.26,.026)+beam(h+.63,.01)+.14*(1.-n.z));
      }
      c+=ice*beam(r-rad,.006);
    } else {
      float z=1./(.08+max(abs(p.x)*.9,abs(p.y)*.68));
      float arc=abs(p.x)*z-.65+.35*pow(max(p.y*z,0.),2.);
      float gate=beam(fract(z*1.1-t*.85)-.5,.03);
      c+=mix(violet,ice,gate)*beam(arc,.015+.035*bass)*(1.+gate*4.);
      c+=gold*gate*(.23+.3*mid)+violet*beam(abs(p.y)*z-1.15,.05);
    }
    gl_FragColor=vec4(1.-exp(-c*(1.05+.5*mid+.44*high+.65*hit)),1.);
  }`;
  let lost = false, lostAt = 0, budget = 1, slowFrames = 0, fastFrames = 0, last = 0, attempts = 0, loc = null;
  function watch(c) {
    c.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; lostAt = performance.now(); });
    c.addEventListener('webglcontextrestored', () => { lost = false; gl = null; });
  }
  watch(canvas);
  // iOS often drops the GPU context when the app goes to the background and never gives
  // it back. A fresh canvas gets a fresh context, so the scene comes back by itself.
  function replaceCanvas() {
    const fresh = canvas.cloneNode(false);
    canvas.replaceWith(fresh);
    canvas = fresh; watch(canvas);
    gl = null; lost = false; loc = null;
  }
  function init() {
    gl = canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:false,powerPreference:'high-performance'}) ||
         canvas.getContext('experimental-webgl',{alpha:false,antialias:false});
    if (!gl) throw Error('WebGL unavailable');
    if (gl.isContextLost()) throw Error('GPU busy');
    program = gl.createProgram();
    function attach(type,source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader,source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS) && !gl.isContextLost()) throw Error(gl.getShaderInfoLog(shader) || 'shader failed');
      gl.attachShader(program,shader);
    }
    attach(gl.VERTEX_SHADER,'attribute vec2 pos; void main(){gl_Position=vec4(pos,0.,1.);}');
    // Fall back to mediump on GPUs without high precision in fragment shaders.
    attach(gl.FRAGMENT_SHADER,'#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n'+fragment.replace('precision highp float;',''));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS) && !gl.isContextLost()) throw Error(gl.getProgramInfoLog(program) || 'link failed');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    const pos=gl.getAttribLocation(program,'pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
    loc = {};
    for (const key of ['size','mode','time','bass','mid','high','hit']) loc[key] = gl.getUniformLocation(program,key);
  }
  const full = document.getElementById('expandViz');
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  const exitFs = () => (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
  full.onclick = () => fsElement() ? exitFs() : (panel.requestFullscreen || panel.webkitRequestFullscreen)?.call(panel);
  for (const ev of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(ev, () => {
    full.textContent = fsElement() ? 'Exit fullscreen' : 'Fullscreen';
    window.app?.resizeCanvas();
  });
  panel.querySelector('.panel-close').addEventListener('click', () => { if (fsElement()) exitFs(); });
  return (name,motion) => {
    const mode = modes.indexOf(name);
    canvas.hidden = mode < 0 || failed;
    if (canvas.hidden) return false;
    if (lost || gl?.isContextLost()) {
      if (!lostAt) lostAt = performance.now();
      if (performance.now() - lostAt > 1500) replaceCanvas(); else return true;
    } else lostAt = 0;
    if (!gl) {
      try { init(); attempts = 0; } catch (e) {
        console.warn(e); gl = null;
        // A busy GPU gets a few retries; a real lack of support falls back to Bars for good.
        if (++attempts < 4 && !/unavailable|ERROR/.test(String(e.message))) { replaceCanvas(); return true; }
        failed = canvas.hidden = true;
        window.app.toast('3D scenes are not supported here (' + String(e.message||e).slice(0,80) + '). Showing Bars.');
        return false;
      }
    }
    // Phones: cap the pixel count, drop resolution if frames run slow (so the GPU never
    // stalls long enough for iOS to kill the context), and creep back up when it's smooth.
    const now = performance.now(), dt = last ? now - last : 16; last = now;
    if (dt > 45 && dt < 500) { fastFrames = 0; if (++slowFrames > 20) { budget = Math.max(.35, budget * .8); slowFrames = 0; } }
    else if (dt < 24) { slowFrames = 0; if (++fastFrames > 240 && budget < 1) { budget = Math.min(1, budget * 1.1); fastFrames = 0; } }
    const touch = matchMedia('(pointer: coarse)').matches;
    const cssW = Math.max(1,canvas.clientWidth), cssH = Math.max(1,canvas.clientHeight);
    const cap = touch ? Math.sqrt(450000/(cssW*cssH)) : 1600/Math.max(cssW,cssH);
    const scale = Math.min(devicePixelRatio || 1, cap) * budget;
    const w=Math.max(1,Math.round(cssW*scale)),h=Math.max(1,Math.round(cssH*scale));
    if(canvas.width!==w || canvas.height!==h){canvas.width=w;canvas.height=h;}
    gl.viewport(0,0,w,h);
    gl.uniform2f(loc.size,w,h);
    gl.uniform1f(loc.mode,mode);
    for (const key of ['time','bass','mid','high','hit']) gl.uniform1f(loc[key],Number.isFinite(motion[key])?motion[key]:0);
    gl.drawArrays(gl.TRIANGLES,0,3);
    return true;
  };
})();
