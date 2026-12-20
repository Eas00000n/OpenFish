import type { CoreHub } from '../core/hub.ts'
import {
  addMomentComment,
  deleteMoment,
  ensureMomentsTables,
  generateMoment,
  listMoments,
  llmHasKey,
  toggleLikeMoment,
} from './moments.ts'
import {
  dayBounds,
  deleteDiary,
  ensureDiaryTable,
  generateDiary,
  listDiaries,
  localDayKey,
} from './diary.ts'

export {
  listMoments,
  generateMoment,
  toggleLikeMoment,
  addMomentComment,
  deleteMoment,
  listDiaries,
  generateDiary,
  deleteDiary,
  localDayKey,
}

const TICK_MS = 30 * 60_000
const MOMENT_MIN_GAP_MS = 4 * 60 * 60_000
const MOMENT_MAX_PER_DAY = 2
const MOMENT_CHANCE = 0.35

export function startSocialScheduler(hub: CoreHub): () => void {
  let stopped = false
  let running = false

  async function tick(): Promise<void> {
    if (stopped || running) return
    running = true
    try {
      const now = Date.now()
      const d = new Date(now)
      const h = d.getHours()
      const m = d.getMinutes()
      const today = localDayKey(now)
      const { start: dayStart, end: dayEnd } = dayBounds(today)

      // 1. Auto Moments: 09:00 - 23:00 local time, < 2 posts today across all pets, >= 4h since last moment, ~35% chance
      if (h >= 9 && h < 23) {
        try {
          ensureMomentsTables(hub.db)
          const todayCount = (
            hub.db
              .prepare('SELECT COUNT(*) AS n FROM social_moments WHERE created_at >= ? AND created_at < ?')
              .get(dayStart, dayEnd) as { n: number }
          ).n
          const lastAt = (
            hub.db.prepare('SELECT MAX(created_at) AS t FROM social_moments').get() as { t: number | null }
          ).t ?? 0

          if (todayCount < MOMENT_MAX_PER_DAY && now - lastAt >= MOMENT_MIN_GAP_MS && Math.random() < MOMENT_CHANCE) {
            const loaded = hub.pets.loaded().filter((app) => {
              try {
                return !!app.life.profile() && llmHasKey(app)
              } catch {
                return false
              }
            })
            const awakeNotAsleep = loaded.filter((app) => {
              try {
                return !app.life.status().asleep
              } catch {
                return true
              }
            })
            const pool = awakeNotAsleep.length ? awakeNotAsleep : loaded
            if (pool.length && !stopped) {
              const picked = pool[Math.floor(Math.random() * pool.length)]
              await generateMoment(hub, { petId: picked.petId ?? 'main' })
            }
          }
        } catch (e) {
          hub.log?.('social', '自动发朋友圈失败', String(e))
        }
      }

      // 2. Auto Bedtime Diary: after 21:30 local time, for awake/loaded onboarded pets with a key who chatted today
      if (!stopped && (h > 21 || (h === 21 && m >= 30))) {
        const loaded = hub.pets.loaded()
        for (const app of loaded) {
          if (stopped) break
          try {
            if (!app.life.profile() || !llmHasKey(app)) continue
            ensureDiaryTable(app.db)
            const hasDiary = app.db.prepare('SELECT 1 FROM life_diary WHERE day = ?').get(today)
            if (hasDiary) continue

            let chattedToday = false
            try {
              const hit = app.db
                .prepare("SELECT 1 FROM bubbles WHERE role = 'user' AND ts >= ? AND ts < ? LIMIT 1")
                .get(dayStart, dayEnd)
              chattedToday = !!hit
            } catch {
              chattedToday = false
            }
            if (!chattedToday) continue

            await generateDiary(app, { day: today })
          } catch (e) {
            app.log('social', '睡前自动写日记失败', String(e))
          }
        }
      }
    } finally {
      running = false
    }
  }

  const timer = setInterval(() => {
    void tick()
  }, TICK_MS)
  timer.unref?.()

  return () => {
    stopped = true
    clearInterval(timer)
  }
}
