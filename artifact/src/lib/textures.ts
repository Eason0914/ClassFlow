// Procedural textures as SVG data URIs (wood grain, paper tooth, fine grain) + global SVG filters.
const svg = (s: string) => `url("data:image/svg+xml,${encodeURIComponent(s)}")`;

const wood = svg(`<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='480'><filter id='w'><feTurbulence type='fractalNoise' baseFrequency='0.0028 0.075' numOctaves='4' seed='11'/><feColorMatrix values='0 0 0 0 0.30  0 0 0 0 0.16  0 0 0 0 0.06  0 0 0 1.25 -0.42'/></filter><rect width='100%' height='100%' filter='url(#w)'/></svg>`);
const grain = svg(`<svg xmlns='http://www.w3.org/2000/svg' width='260' height='260'><filter id='g'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.42  0 0 0 0 0.33  0 0 0 0 0.22  0 0 0 0.75 -0.33'/></filter><rect width='100%' height='100%' filter='url(#g)'/></svg>`);
const tooth = svg(`<svg xmlns='http://www.w3.org/2000/svg' width='420' height='420'><filter id='t'><feTurbulence type='fractalNoise' baseFrequency='0.045' numOctaves='4' seed='3' stitchTiles='stitch' result='n'/><feDiffuseLighting in='n' lighting-color='#fffaf0' surfaceScale='2.2'><feDistantLight azimuth='225' elevation='62'/></feDiffuseLighting><feComponentTransfer><feFuncR type='linear' slope='0.35' intercept='0.68'/><feFuncG type='linear' slope='0.35' intercept='0.66'/><feFuncB type='linear' slope='0.35' intercept='0.62'/></feComponentTransfer></filter><rect width='100%' height='100%' filter='url(#t)'/></svg>`);

export const TEXTURE_CSS = `:root{--woodgrain:${wood};--grain:${grain};--tooth:${tooth};}`;

/** Filters referenced from CSS: #wax (rough crayon fill with paper showing through), #rough (pencil wobble), #ink (stamp ink). */
export const FILTER_DEFS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <defs>
    <filter id="wax" x="-6%" y="-12%" width="112%" height="124%">
      <feTurbulence type="fractalNoise" baseFrequency="0.07 0.11" numOctaves="2" seed="5" result="warp"/>
      <feDisplacementMap in="SourceGraphic" in2="warp" scale="4.5" xChannelSelector="R" yChannelSelector="G" result="rough"/>
      <feTurbulence type="fractalNoise" baseFrequency="0.95" numOctaves="2" seed="9" result="grain"/>
      <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -9 0 0 0 6.1" result="holes"/>
      <feComposite in="rough" in2="holes" operator="in" result="speckled"/>
      <feTurbulence type="fractalNoise" baseFrequency="0.35 1.6" numOctaves="1" seed="2" result="streak"/>
      <feColorMatrix in="streak" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -5 0 0 0 3.6" result="streakMask"/>
      <feComposite in="speckled" in2="streakMask" operator="in"/>
    </filter>
    <filter id="rough" x="-5%" y="-30%" width="110%" height="160%">
      <feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="4" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="ink" x="-10%" y="-10%" width="120%" height="120%">
      <feTurbulence type="fractalNoise" baseFrequency="0.06" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.5" xChannelSelector="R" yChannelSelector="G" result="d"/>
      <feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="2" seed="1" result="g"/>
      <feColorMatrix in="g" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -6 0 0 0 4.3" result="m"/>
      <feComposite in="d" in2="m" operator="in"/>
    </filter>
  </defs>
</svg>`;
