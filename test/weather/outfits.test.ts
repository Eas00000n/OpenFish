// The outfit catalog: temperature bands (edges), missing room art, the season rule, names in three languages.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { OUTFITS, artFromIndex, bandText, findOutfit, forTemp, outfitsFor, seasonTemp } from '../../src/weather/outfits.ts'
import { liveArt } from '../../src/weather/wardrobe.ts'

const ALL_ART = ['snowcape', 'tophat', 'summer', 'hoodie', 'cardigan', 'scarf']

test('大肥鱼: band edges by the daily feels-like (rounded to whole degrees)', () => {
  const whale = outfitsFor('whale', ALL_ART)
  const cases: [number, string][] = [[-25, 'whalehood'], [3, 'whalehood'], [3.4, 'whalehood'], [3.5, 'snowcape'], [4, 'snowcape'], [12, 'snowcape'],
    [12.6, 'tophat'], [13, 'tophat'], [22, 'tophat'], [22.5, 'summer'], [23, 'summer'], [40, 'summer']]
  for (const [c, id] of cases) assert.equal(forTemp(whale, c).id, id, `${c}°C`)
  assert.deepEqual(whale.map((o) => o.id), ['whalehood', 'snowcape', 'tophat', 'summer', 'hoodie', 'cardigan', 'scarf'])
})

test('other creatures: their own five bands; dress and raincoat only from the wardrobe', () => {
  const any = outfitsFor('any', null)
  const cases: [number, string][] = [[-5, 'down'], [3, 'down'], [4, 'sweater'], [11, 'sweater'], [12, 'hoodie'], [18, 'hoodie'], [19, 'shirt'], [24, 'shirt'], [25, 'tee'], [35, 'tee']]
  for (const [c, id] of cases) assert.equal(forTemp(any, c).id, id, `${c}°C`)
  assert.deepEqual(any.map((o) => o.id), ['down', 'sweater', 'hoodie', 'shirt', 'tee', 'dress', 'raincoat'])
  assert.ok(any.every((o) => !o.art && !o.avatar))
})

test('room art missing: the outfit is not offered and its band falls to the nearest one that has art', () => {
  const site = outfitsFor('whale', ['snowcape', 'tophat'])
  assert.deepEqual(site.map((o) => o.id), ['whalehood', 'snowcape', 'tophat']) // whalehood is drawn with the snowcape art
  assert.equal(forTemp(site, 30).id, 'tophat') // summer -> tophat
  assert.equal(forTemp(site, -10).id, 'whalehood')
  const onlyHat = outfitsFor('whale', ['tophat'])
  assert.equal(forTemp(onlyHat, -10).id, 'tophat')
  assert.deepEqual(outfitsFor('whale', null).map((o) => o.id), ['whalehood', 'snowcape', 'tophat']) // no index.json: the site's two
})

test('the art index: outfits that have a window scene (also a flat one)', () => {
  assert.deepEqual(artFromIndex({ keys: ['window-snowcape', 'sleep-pj', 'eat-tophat', 'window-tophat'] }), ['snowcape', 'tophat'])
  assert.deepEqual(artFromIndex({ keys: ['window-tophat'], flat: ['window-summer'] }), ['tophat', 'summer'])
  assert.equal(artFromIndex(null), null)
  assert.equal(artFromIndex({ keys: [] }), null)
  // the shipped index (art package): at least the site's two outfits, and what liveArt() reads is the same
  const shipped = artFromIndex(JSON.parse(readFileSync(new URL('../../web/public/art/live/index.json', import.meta.url), 'utf8')))
  assert.ok(shipped?.includes('snowcape') && shipped.includes('tophat'))
  assert.deepEqual(liveArt()?.sort(), shipped!.sort())
})

test('no forecast: by month, south of the equator six months later', () => {
  const at = (m: number) => new Date(2026, m, 15, 12).getTime()
  const north = Array.from({ length: 12 }, (_, m) => seasonTemp(at(m)))
  assert.deepEqual(north, [2, 2, 9, 15, 20, 25, 28, 28, 24, 17, 9, 2])
  assert.equal(seasonTemp(at(0), 31), 2)
  assert.equal(seasonTemp(at(0), -33.9), 28) // January in Sydney
  assert.equal(seasonTemp(at(6), -33.9), 2)
  const whale = outfitsFor('whale', ALL_ART)
  assert.equal(forTemp(whale, seasonTemp(at(11))).id, 'whalehood')
  assert.equal(forTemp(whale, seasonTemp(at(3))).id, 'tophat')
  assert.equal(forTemp(whale, seasonTemp(at(6))).id, 'summer')
})

test('an outfit by id or by name in 简体, 繁體 or English', () => {
  const whale = outfitsFor('whale', ALL_ART), any = outfitsFor('any', null)
  const cases: [typeof whale, string, string | undefined][] = [
    [whale, 'snowcape', 'snowcape'], [whale, '鲸鱼斗篷', 'snowcape'], [whale, '鯨魚斗篷', 'snowcape'], [whale, 'Whale Cape', 'snowcape'], [whale, '斗篷', 'snowcape'],
    [whale, '鲸鱼帽斗篷🐳', 'whalehood'], [whale, 'whale hood cape', 'whalehood'], [whale, '小禮帽洋裝', 'tophat'], [whale, '白裙子', 'summer'],
    [whale, '灰色帽T', 'hoodie'], [whale, 'red scarf', 'scarf'], [whale, '「针织开衫」', 'cardigan'],
    [any, '帽T', 'hoodie'], [any, 'T-shirt and shorts', 'tee'], [any, '洋裝', 'dress'], [any, '羽絨外套', 'down'], [any, 'raincoat', 'raincoat'],
    [whale, '睡衣', undefined], [whale, '', undefined], [any, '鲸鱼斗篷', undefined],
  ]
  for (const [list, q, id] of cases) assert.equal(findOutfit(list, q)?.id, id, q)
})

test('band labels for the wardrobe sheet', () => {
  const by = (id: string, f = 'whale') => OUTFITS.find((o) => o.id === id && o.for === f)!
  assert.equal(bandText(by('whalehood')), '≤3°C')
  assert.equal(bandText(by('snowcape')), '4–12°C')
  assert.equal(bandText(by('summer')), '≥23°C')
  assert.equal(bandText(by('scarf')), '')
})
