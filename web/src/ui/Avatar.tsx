import type { PetProfile } from '../api.ts'
import { avatarUrl, petName } from '../util.ts'

// The default whale has a picture; other creatures get their emoji.
export function Avatar({ profile, size, className = 'avatar', alt }: { profile: PetProfile | null; size: number; className?: string; alt?: boolean }) {
  const url = avatarUrl(profile)
  if (url) return <img className={className} src={url} alt={alt ? petName(profile) : ''} width={size} height={size} />
  return (
    <span className={className + ' emoji-avatar'} style={{ width: size, height: size, fontSize: size * 0.58 }} role={alt ? 'img' : undefined}
      aria-label={alt ? petName(profile) : undefined} aria-hidden={alt ? undefined : true}>{profile?.avatar}</span>
  )
}
