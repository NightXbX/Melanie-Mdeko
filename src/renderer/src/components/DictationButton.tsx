import { useEffect, useRef, useState } from 'react'
import { prepareRecording, wav } from '../lib/audio'
import { finalDictation } from '@shared/dictation'
import { downsample, SpeechSegmenter } from '../lib/live-dictation'
import { useRestartGuard } from '../lib/restart-guard'
import { Icon } from './Icon'

// Dictée au micro : un clic pour parler, un clic pour finir. Le texte s'écrit pendant qu'elle parle (chaque bout
// de phrase, entre deux pauses, est écouté par le modèle audio des Réglages) ; à la fin, tout l'enregistrement est
// relu d'un coup pour un texte propre (ponctuation, sans « euh », version finale quand on se reprend).
// onLive : texte provisoire pendant la dictée (null = dictée annulée, remettre le champ comme avant).

const MAX_SECONDS = 10 * 60
const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type State = { step: 'idle' } | { step: 'recording'; seconds: number } | { step: 'finishing'; live: boolean }

interface Props {
  onText(text: string): void
  onLive?(text: string | null): void
  onError(message: string | null): void
  disabled?: boolean
}

export function DictationButton(props: Props) {
  const [state, setState] = useState<State>({ step: 'idle' })
  const [level, setLevel] = useState(0)
  useRestartGuard(state.step !== 'idle')
  const recorder = useRef<MediaRecorder | null>(null)
  const cleanup = useRef<() => void>(() => {})
  const cancelled = useRef(false)
  // Toujours les dernières fonctions du parent (la dictée dure plus longtemps qu'un rendu).
  const latest = useRef(props)
  latest.current = props

  useEffect(
    () => () => {
      cancelled.current = true
      recorder.current?.stop()
      cleanup.current()
    },
    []
  )

  const start = async () => {
    const { onError } = latest.current
    onError(null)
    if (!(await window.mdeko.assistant.microphoneAccess())) {
      onError('Le micro n’est pas autorisé pour Mdeko : Réglages Système › Confidentialité et sécurité › Micro, cochez Mdeko.')
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      onError(
        (e as DOMException).name === 'NotAllowedError'
          ? 'Le micro n’est pas autorisé pour Mdeko : Réglages Système › Confidentialité et sécurité › Micro, cochez Mdeko.'
          : 'Aucun micro n’est disponible.'
      )
      return
    }
    const context = new AudioContext()
    const source = context.createMediaStreamSource(stream)

    // Niveau du son, pour voir que le micro entend.
    const analyser = context.createAnalyser()
    analyser.fftSize = 256
    source.connect(analyser)
    const samples = new Uint8Array(analyser.fftSize)
    let frame = 0
    const tick = () => {
      analyser.getByteTimeDomainData(samples)
      let peak = 0
      for (const v of samples) peak = Math.max(peak, Math.abs(v - 128))
      setLevel(Math.min(1, peak / 64))
      frame = requestAnimationFrame(tick)
    }
    tick()

    // Texte en direct : chaque bout de phrase part à l'écoute dès qu'elle marque une pause, et s'écrit à sa
    // place (dans l'ordre où elle l'a dit, même si les réponses arrivent dans le désordre). Un bout raté laisse
    // un trou que la relecture finale comblera ; le direct continue.
    const pieces: string[] = []
    const pending: Promise<void>[] = []
    let missed = 0
    let finished = false
    const liveText = () => pieces.filter(Boolean).join(' ')
    const segmenter = new SpeechSegmenter((segment) => {
      const i = pieces.push('') - 1
      pending.push(
        window.mdeko.assistant
          .dictatePart(wav(segment))
          .then((text) => {
            pieces[i] = text.trim()
            if (!finished && !cancelled.current) latest.current.onLive?.(liveText())
          })
          .catch(() => void missed++)
      )
    })
    // ScriptProcessor : simple et suffisant pour lire le son au fil de l'eau (rien n'est rejoué : gain nul).
    const tap = context.createScriptProcessor(4096, 1, 1)
    const mute = context.createGain()
    mute.gain.value = 0
    tap.onaudioprocess = (e) => segmenter.push(downsample(e.inputBuffer.getChannelData(0), context.sampleRate))
    source.connect(tap)
    tap.connect(mute)
    mute.connect(context.destination)

    const startedAt = Date.now()
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000)
      setState({ step: 'recording', seconds })
      if (seconds >= MAX_SECONDS) recorder.current?.stop()
    }, 250)
    cleanup.current = () => {
      clearInterval(timer)
      cancelAnimationFrame(frame)
      tap.onaudioprocess = null
      stream.getTracks().forEach((t) => t.stop())
      void context.close()
      setLevel(0)
    }

    const parts: Blob[] = []
    const rec = new MediaRecorder(stream, MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? { mimeType: 'audio/webm;codecs=opus' } : undefined)
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data)
    rec.onstop = async () => {
      cleanup.current()
      recorder.current = null
      if (cancelled.current) {
        cancelled.current = false
        finished = true
        latest.current.onLive?.(null)
        setState({ step: 'idle' })
        return
      }
      segmenter.flush()
      setState({ step: 'finishing', live: !!liveText() })
      try {
        const blob = new Blob(parts, { type: rec.mimeType || 'audio/webm' })
        const sound = await prepareRecording(new File([blob], 'dictee.webm', { type: blob.type }))
        if (sound.durationS < 0.5) {
          finished = true
          latest.current.onLive?.(null)
          return
        }
        // Relecture de tout l'enregistrement ; si elle échoue, le texte écrit en direct reste.
        const [final] = await Promise.allSettled([window.mdeko.assistant.dictate(sound.chunks, sound.durationS), Promise.all(pending)])
        finished = true
        const text = finalDictation(final.status === 'fulfilled' ? final.value.trim() : '', liveText(), missed === 0)
        if (text) latest.current.onText(text)
        else {
          latest.current.onLive?.(null)
          latest.current.onError(final.status === 'rejected' ? cleanError(final.reason) : 'Je n’ai rien entendu : rapprochez-vous du micro et réessayez.')
        }
      } catch (e) {
        finished = true
        if (liveText()) latest.current.onText(liveText())
        else {
          latest.current.onLive?.(null)
          latest.current.onError(cleanError(e))
        }
      } finally {
        setState({ step: 'idle' })
      }
    }
    recorder.current = rec
    rec.start(1000)
    setState({ step: 'recording', seconds: 0 })
  }

  const stop = () => recorder.current?.stop()
  const cancel = () => {
    cancelled.current = true
    recorder.current?.stop()
  }

  if (state.step === 'recording') {
    const m = Math.floor(state.seconds / 60)
    const s = String(state.seconds % 60).padStart(2, '0')
    return (
      <span className="dictation is-recording">
        <button type="button" className="dictation-cancel" onClick={cancel} title="Annuler la dictée">
          <Icon name="xmark" size={12} />
        </button>
        <span className="dictation-level" style={{ ['--level' as string]: level }} />
        <span className="dictation-time">
          {m}:{s}
        </span>
        <button type="button" className="dictation-stop" onClick={stop}>
          <Icon name="stop" size={12} />
          Terminer
        </button>
      </span>
    )
  }
  if (state.step === 'finishing') {
    return (
      <span className="dictation is-transcribing">
        <span className="assistant-dots" />
        {state.live ? 'Je relis…' : 'J’écris ce que vous avez dit…'}
      </span>
    )
  }
  return (
    <button type="button" className="dictation-mic" title="Dicter" disabled={props.disabled} onClick={() => void start()}>
      <Icon name="mic" size={18} />
    </button>
  )
}
