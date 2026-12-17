// What the server process (server-host.ts) tells the shell (main.ts): just enough for tray, badge and notifications.
import type { Activity, Lang } from '../../src/types.ts'

export interface ShellPet { id: string; name: string; avatar: string; onboarded: boolean; muted: boolean; unread: number; status: string }
export interface ShellRoom { id: string; name: string; members: string[]; muted: boolean; unread: number }
export interface ShellInfo {
  language: Lang | 'system'; notifications: boolean; sound: boolean; theme: string; workspace: string
  mainProactive: string; mainName: string
  pets: ShellPet[]; rooms: ShellRoom[]
}
export type ShellEvent =
  | { type: 'pets'; pets: ShellPet[] }
  | { type: 'rooms'; rooms: ShellRoom[] }
  | { type: 'message'; petId: string; text: string; sticker?: string; images: number }
  | { type: 'room_message'; roomId: string; from: string; text: string; sticker?: string; images: number }
  | { type: 'activity'; petId: string; activity: Activity }
