// Every area file, merged into the dictionaries by ../index.ts. One file per owner so builders don't collide.
import type { AreaDict } from '../index.ts'
import activity from './activity.ts'
import body from './body.ts'
import computer from './computer.ts'
import core from './core.ts'
import desktop from './desktop.ts'
import life from './life.ts'
import memory from './memory.ts'
import room from './room.ts'
import rooms from './rooms.ts'
import skills from './skills.ts'
import sleep from './sleep.ts'
import stats from './stats.ts'
import tools from './tools.ts'
import weather from './weather.ts'
import web from './web.ts'
import webNew from './web-new.ts'
import web4 from './web4.ts'

export const areas: AreaDict[] = [activity, computer, core, desktop, life, memory, rooms, skills, tools, web, webNew, body, sleep, weather, room, web4, stats]
export const areaNames = ['activity', 'computer', 'core', 'desktop', 'life', 'memory', 'rooms', 'skills', 'tools', 'web', 'web-new', 'body', 'sleep', 'weather', 'room', 'web4', 'stats']
