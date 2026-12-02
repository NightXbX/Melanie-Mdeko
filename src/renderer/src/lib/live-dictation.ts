// Dictée en direct : le son du micro est ramené à 16 kHz puis coupé à chaque pause, pour que chaque bout de
// phrase parte à l'écoute pendant qu'elle continue de parler.

export const LIVE_RATE = 16_000

// Moyenne par paquets : suffisant pour la voix (micro à 44,1 ou 48 kHz → 16 kHz).
export function downsample(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === LIVE_RATE) return input.slice()
  const ratio = fromRate / LIVE_RATE
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = end > start ? sum / (end - start) : 0
  }
  return out
}

// Des bouts assez longs (une phrase ou deux) : sur un extrait trop court, le modèle d'écoute devine ou invente.
const PAUSE_S = 0.9 // pause qui termine un bout de phrase
const SHORT_PAUSE_S = 0.35 // suffit au-delà de LONG_S
const LONG_S = 10
const MAX_S = 20
const MIN_SPEECH_S = 1.2
const LEAD_S = 0.3 // silence gardé avant la parole

// Découpe le son en bouts de phrase. La parole est repérée par son niveau, comparé au bruit de fond de la pièce.
export class SpeechSegmenter {
  private frames: Float32Array[] = []
  private length = 0
  private speech = 0
  private silence = 0
  private noise = 0.004

  constructor(private readonly onSegment: (samples: Float32Array) => void) {}

  push(frame: Float32Array): void {
    if (!frame.length) return
    let sum = 0
    for (const v of frame) sum += v * v
    const rms = Math.sqrt(sum / frame.length)
    const isSpeech = rms > Math.max(0.008, this.noise * 2.5)
    // Bruit de fond : suit vite une baisse, lentement une hausse.
    if (!isSpeech) this.noise = rms < this.noise ? rms : this.noise * 0.98 + rms * 0.02

    const seconds = frame.length / LIVE_RATE
    this.frames.push(frame)
    this.length += frame.length
    if (isSpeech) {
      this.speech += seconds
      this.silence = 0
    } else this.silence += seconds

    // Rien dit pour l'instant : on ne garde qu'un court silence avant la parole.
    if (this.speech === 0) {
      while (this.frames.length > 1 && this.length - this.frames[0].length >= LEAD_S * LIVE_RATE) this.length -= this.frames.shift()!.length
      return
    }
    const total = this.length / LIVE_RATE
    if (this.speech >= MIN_SPEECH_S && (this.silence >= PAUSE_S || (total >= LONG_S && this.silence >= SHORT_PAUSE_S) || total >= MAX_S)) this.emit()
    // Un mot court puis un long silence : il part quand même, au lieu d'attendre la phrase suivante.
    else if (total >= MAX_S) this.flush()
  }

  // Fin de la dictée : le dernier bout part s'il contient de la parole.
  flush(): void {
    if (this.speech >= 0.4) this.emit()
    else this.reset()
  }

  private emit(): void {
    const samples = new Float32Array(this.length)
    let at = 0
    for (const f of this.frames) {
      samples.set(f, at)
      at += f.length
    }
    this.reset()
    this.onSegment(samples)
  }

  private reset(): void {
    this.frames = []
    this.length = 0
    this.speech = 0
    this.silence = 0
  }
}
