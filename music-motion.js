'use strict';

function createMusicMotion() {
  let last, time = 0, pulse = 0, cooldown = 0;
  const bands = [0,0,0].map(() => ({peak:0, level:0, average:0}));
  const edges = [25,180,2400,14000];
  return (db, hz, now, sensitivity = 1) => {
    const dt = Math.min(.08, Math.max(0,(now - (last ?? now-16))/1000));
    last = now;
    let onset = 0;
    for (let i=0; i<3; i++) {
      const b = bands[i];
      let power = 0;
      const end = Math.min(db.length, Math.ceil(edges[i+1]/hz));
      for (let j=Math.max(1,Math.ceil(edges[i]/hz)); j<end; j++) {
        if (db[j] > -78) power += 10 ** (db[j]/10);
      }
      // Slowly release each band's peak so quiet passages stay responsive.
      const amp = Math.sqrt(power);
      b.peak = Math.max(.008, amp, b.peak*Math.exp(-dt/2));
      const value = amp/b.peak;
      onset = Math.max(onset,((amp-b.average)/b.peak-.12)*[1,.65,.45][i]);
      b.average += (amp-b.average)*(1-Math.exp(-dt/.19));
      b.level += (value-b.level)*(1-Math.exp(-dt/(value>b.level ? .018 : .095)));
      if (b.level < .002) b.level = 0;
    }
    cooldown -= dt;
    pulse *= Math.exp(-dt/.115);
    if (onset > .16 && cooldown <= 0) {
      pulse = Math.min(1,onset*1.65);
      cooldown = .135;
    }
    if (pulse < .002) pulse = 0;
    const [bass,mid,high] = bands.map(b => Math.min(1.25,b.level*sensitivity));
    const hit = Math.min(1,pulse*sensitivity);
    time += dt*(.85*bass+.72*mid+.45*high+1.6*hit);
    return {time,bass,mid,high,hit};
  };
}
if (typeof module !== 'undefined') module.exports = createMusicMotion;

