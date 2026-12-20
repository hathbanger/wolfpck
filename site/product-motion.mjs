import { productMarkPaths, productMarkTransform } from '../runtime/product-mark.ts'

// The approved outline is immutable at rest. Only the ear tips and their
// adjoining segments move during expressions; the crown, jaws and muzzle stay put.
const outline = productMarkPaths[0]
const leftFlick = outline.replace('M 179,132', 'M 161,147').replace('L 197,223 L 182,287 L 168,256', 'L 189,227 L 174,289 L 159,258')
const leftPerk = outline.replace('M 179,132', 'M 185,120').replace('L 197,223 L 182,287 L 168,256', 'L 200,219 L 185,285 L 174,254')
const rightFlick = outline.replace('L 487,132 L 498,256 L 484,287 L 469,223', 'L 505,147 L 507,258 L 492,289 L 477,227')
const rightPerk = outline.replace('L 487,132 L 498,256 L 484,287 L 469,223', 'L 481,120 L 492,254 L 481,285 L 466,219')
const bothPerk = leftPerk.replace('L 487,132 L 498,256 L 484,287 L 469,223', 'L 481,120 L 492,254 L 481,285 L 466,219')
const slit = (height = 1, width = 1) => `transform: rotate(var(--eye-angle)) scale(${width}, ${height}) rotate(var(--eye-counterangle));`
const shape = (path, fill, className = '', children = '') => `<path${className ? ` class="${className}"` : ''} fill="${fill}" d="${path}" transform="${productMarkTransform}">${children}</path>`

// The masks sit on the eyes' own diagonal axes. Closing along those axes
// retains the angular eyelid line instead of squeezing both eyes about the face center.
const motion = `
.wolf-head { transform-box: view-box; transform-origin: 32px 47px; }
.wolf-eye { transform-box: view-box; }
.wolf-eye-left { transform-origin: 24.3px 33.4px; --eye-angle: 31deg; --eye-counterangle: -31deg; }
.wolf-eye-right { transform-origin: 39.7px 33.4px; --eye-angle: -31deg; --eye-counterangle: 31deg; }
@media (prefers-reduced-motion: no-preference) {
  .wolf-head { animation: wolf-idle-head 16s ease-in-out infinite; }
  .wolf-eye { animation: wolf-idle-eyes 16s linear infinite; }
  .wolf-random .wolf-head, .wolf-random .wolf-eye { animation: none; }
  .wolf-random { --turn: -2.2deg; --tilt: 4deg; --return: -.6deg; }
  .wolf-random[data-side="right"] { --turn: 2.2deg; --tilt: -4deg; --return: .6deg; }
  .wolf-random[data-expression="blink"] .wolf-eye { animation: wolf-blink 340ms linear both; }
  .wolf-random[data-expression="double-blink"] .wolf-eye { animation: wolf-double-blink 850ms linear both; }
  .wolf-random[data-expression="attention"] .wolf-head { animation: wolf-listen 1900ms ease-in-out both; }
  .wolf-random[data-expression="curious"] .wolf-head { animation: wolf-curious 2300ms ease-in-out both; }
  .wolf-random[data-expression="curious"] .wolf-eye-left { animation: wolf-curious-open 2300ms ease-in-out both; }
  .wolf-random[data-expression="curious"] .wolf-eye-right { animation: wolf-curious-narrow 2300ms ease-in-out both; }
  .wolf-random[data-expression="curious"][data-side="right"] .wolf-eye-left { animation-name: wolf-curious-narrow; }
  .wolf-random[data-expression="curious"][data-side="right"] .wolf-eye-right { animation-name: wolf-curious-open; }
  .wolf-random[data-expression="squint"] .wolf-head { animation: wolf-squint-head 1800ms ease-in-out both; }
  .wolf-random[data-expression="squint"] .wolf-eye { animation: wolf-squint 1800ms ease-in-out both; }
  .wolf-random[data-expression="alert"] .wolf-head { animation: wolf-alert 1500ms ease-in-out both; }
  .wolf-random[data-expression="alert"] .wolf-eye { animation: wolf-alert-eyes 1500ms ease-in-out both; }

  @keyframes wolf-idle-head {
    0%, 15%, 50%, 78%, 100% { transform: none; }
    35% { transform: translateY(-.22px) rotate(-.65deg); }
    63% { transform: translateY(.15px) rotate(.45deg); }
  }
  @keyframes wolf-idle-eyes {
    0%, 18%, 20.1%, 68%, 70.1%, 100% { ${slit()} }
    18.6%, 19%, 68.6%, 69% { ${slit(.035, .96)} }
  }
  @keyframes wolf-blink {
    0%, 100% { ${slit()} }
    0% { animation-timing-function: cubic-bezier(.48,.02,.88,.55); }
    27%, 37% { ${slit(.035, .96)} }
    37% { animation-timing-function: cubic-bezier(.15,.65,.25,1); }
    79% { ${slit(1.035)} }
  }
  @keyframes wolf-double-blink {
    0%, 37%, 54%, 92%, 100% { ${slit()} }
    11%, 15%, 65%, 69% { ${slit(.035, .96)} }
    30%, 87% { ${slit(1.035)} }
  }
  @keyframes wolf-listen {
    0%, 100% { transform: none; }
    11% { transform: translateY(.12px) rotate(.3deg); }
    30%, 65% { transform: translateY(-.2px) rotate(var(--turn)); }
    86% { transform: rotate(var(--return)); }
  }
  @keyframes wolf-curious {
    0%, 100% { transform: none; }
    15% { transform: rotate(var(--return)); }
    34%, 70% { transform: translateY(-.22px) rotate(var(--tilt)); }
    89% { transform: rotate(var(--return)); }
  }
  @keyframes wolf-curious-open {
    0%, 100% { ${slit()} }
    35%, 70% { ${slit(1.22, 1.01)} }
  }
  @keyframes wolf-curious-narrow {
    0%, 100% { ${slit()} }
    35%, 70% { ${slit(.76, .98)} }
  }
  @keyframes wolf-squint-head {
    0%, 100% { transform: none; }
    30%, 68% { transform: translateY(.5px) scale(1.013); }
    88% { transform: translateY(-.1px); }
  }
  @keyframes wolf-squint {
    0%, 100% { ${slit()} }
    32%, 69% { ${slit(.43, .97)} }
    87% { ${slit(1.025)} }
  }
  @keyframes wolf-alert {
    0%, 100% { transform: none; }
    9% { transform: translateY(.28px) scale(.997); }
    25% { transform: translateY(-1.05px) scale(1.014); }
    58% { transform: translateY(-.48px); }
    82% { transform: translateY(.12px); }
  }
  @keyframes wolf-alert-eyes {
    0%, 100% { ${slit()} }
    9% { ${slit(.9)} }
    25%, 52% { ${slit(1.26, 1.025)} }
  }
}
`

// Native SVG path interpolation works across Chromium and WebKit. Each ear
// movement has matched path commands, a neutral first/last frame and a spline
// per interval. The scheduler starts or stops it alongside the CSS eye/head motion.
function earMotion(name, duration, times, paths, fast = false) {
  const easing = fast ? '.2 .7 .3 1' : '.42 0 .58 1'
  return `<animate data-ear-motion="${name}" attributeName="d" begin="indefinite" dur="${duration}ms" fill="remove" calcMode="spline" keyTimes="${times.join(';')}" keySplines="${paths.slice(1).map(() => easing).join(';')}" values="${paths.join(';')}"/>`
}
const earAnimations = [
  earMotion('ear-twitch-left', 620, [0,.17,.4,.65,.76,1], [outline,leftFlick,leftPerk,outline,leftFlick,outline], true),
  earMotion('ear-twitch-right', 620, [0,.17,.4,.65,.76,1], [outline,rightFlick,rightPerk,outline,rightFlick,outline], true),
  earMotion('attention-left', 1900, [0,.14,.2,.29,.72,1], [outline,leftPerk,leftFlick,leftPerk,leftPerk,outline]),
  earMotion('attention-right', 1900, [0,.14,.2,.29,.72,1], [outline,rightPerk,rightFlick,rightPerk,rightPerk,outline]),
  earMotion('curious-left', 2300, [0,.35,.7,1], [outline,rightPerk,rightPerk,outline]),
  earMotion('curious-right', 2300, [0,.35,.7,1], [outline,leftPerk,leftPerk,outline]),
  earMotion('alert-left', 1500, [0,.23,.6,1], [outline,bothPerk,bothPerk,outline]),
  earMotion('alert-right', 1500, [0,.23,.6,1], [outline,bothPerk,bothPerk,outline]),
].join('')

export function animatedProductMark(svg, coat) {
  const eyes = productMarkPaths.slice(1, 3).map((path, index) => `<g class="wolf-eye wolf-eye-${index === 0 ? 'left' : 'right'}">${shape(path, 'black')}</g>`).join('')
  const mask = `<mask id="wolf-cutouts" maskUnits="userSpaceOnUse" mask-type="luminance" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="white"/><g class="wolf-eyes">${eyes}</g>${shape(productMarkPaths[3], 'black')}</mask>`
  return `${svg}<style>${motion}</style><defs>${mask}</defs><g class="wolf-head"><g mask="url(#wolf-cutouts)">${shape(outline, coat, 'wolf-outline', earAnimations)}</g></g></svg>`
}
