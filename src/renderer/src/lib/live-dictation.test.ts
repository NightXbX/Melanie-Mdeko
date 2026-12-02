import { describe, expect, it } from 'vitest'
import { downsample, LIVE_RATE, SpeechSegmenter } from './live-dictation'

const FRAME = 1365 // ~85 ms à 16 kHz, comme un paquet de 4096 à 48 kHz
const voice = (n = FRAME) => Float32Array.from({ length: n }, (_, i) => 0.2 * Math.sin(i / 3))
const quiet = (n = FRAME) => new Float32Array(n).fill(0.001)
const seconds = (s: number) => Math.ceil((s * LIVE_RATE) / FRAME)

function run(script: [kind: 'voice' | 'quiet', s: number][]) {
  const segments: number[] = []
  const seg = new SpeechSegmenter((samples) => segments.push(samples.length / LIVE_RATE))
  for (const [kind, s] of script) for (let i = 0; i < seconds(s); i++) seg.push(kind === 'voice' ? voice() : quiet())
  return { seg, segments }
}

describe('dictée en direct', () => {
  it('ramène le son du micro à 16 kHz', () => {
    expect(downsample(new Float32Array(4800).fill(0.5), 48_000)).toHaveLength(1600)
    expect(downsample(new Float32Array(4410), 44_100)).toHaveLength(1600)
    expect(downsample(new Float32Array(300).fill(0.5), 48_000)[0]).toBeCloseTo(0.5)
  })

  it('coupe à chaque pause, pas pendant le silence', () => {
    const { segments } = run([
      ['quiet', 3],
      ['voice', 2],
      ['quiet', 1],
      ['voice', 1.5],
      ['quiet', 2]
    ])
    expect(segments).toHaveLength(2)
    // Le long silence du début n'est pas envoyé.
    expect(segments[0]).toBeLessThan(3.2)
  })

  it('coupe une longue phrase sans pause', () => {
    const { segments } = run([['voice', 20]])
    expect(segments).toHaveLength(1)
    expect(segments[0]).toBeLessThanOrEqual(15.1)
  })

  it('envoie le dernier bout à la fin, rien si silence', () => {
    const a = run([['voice', 1]])
    a.seg.flush()
    expect(a.segments).toHaveLength(1)
    const b = run([['quiet', 2]])
    b.seg.flush()
    expect(b.segments).toHaveLength(0)
  })
})
