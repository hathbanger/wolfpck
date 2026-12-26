import { gameIconFile } from '../runtime/game-icon-path'
export const defaultPackIcon = 'GiCircleForest'
export function iconLabel(id: string) {
  return id.slice(2).replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}
export function PackIcon({
  name = defaultPackIcon,
  size = 32,
  color,
}: {
  name?: string | null
  size?: number
  color?: string
}) {
  const src = './game-icons/' + gameIconFile(/^Gi[A-Za-z0-9]+$/.test(name!) ? name! : defaultPackIcon)
  if (color) return <span aria-hidden="true" className="pack-symbol-tinted"
    style={{ width: size, height: size, backgroundColor: color, maskImage: `url("${src}")` }} />
  return (
    <img
      className="pack-symbol"
      alt=""
      width={size}
      height={size}
      draggable={false}
      src={src}
    />
  )
}
export function DenIcon({ size = 16 }: { size?: number }) {
  return <PackIcon name="GiHut" size={size} color="currentColor" />
}
export function CommandCenterIcon({ size = 19 }: { size?: number }) {
  return <PackIcon name="GiWolfHowl" size={size} color="currentColor" />
}
