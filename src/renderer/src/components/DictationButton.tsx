import { useEffect, useRef, useState } from 'react'
import { prepareRecording } from '../lib/audio'
import { Icon } from './Icon'

// Dictée au micro, comme dans Claude ou ChatGPT : un clic pour parler, un clic pour finir. Le son est
// transcrit par le modèle audio des Réglages, qui rend un texte propre (ponctuation, sans « euh »,
// version finale quand on se reprend) ; le texte s'ajoute au champ, à relire avant d'envoyer.

const MAX_SECONDS = 10 * 60
const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type State = { step: 'idle' } | { step: 'recording'; seconds: number } | { step: 'transcribing' }

export function DictationButton({ onText, onError, disabled }: { onText(text: string): void; onError(message: string | null): void; disabled?: boolean }) {
  const [state, setState] = useState<State>({ step: 'idle' })
  const [level, setLevel] = useState(0)
  const recorder = useRef<MediaRecorder | null>(null)
  const cleanup = useRef<() => void>(() => {})
  const cancelled = useRef(false)

  useEffect(() => () => {
    cancelled.current = true
    recorder.current?.stop()
    cleanup.current()
  }, [])

  const start = async () => {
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
    // Niveau du son, pour voir que le micro entend.
    const context = new AudioContext()
    const analyser = context.createAnalyser()
    analyser.fftSize = 256
    context.createMediaStreamSource(stream).connect(analyser)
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
    const startedAt = Date.now()
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000)
      setState({ step: 'recording', seconds })
      if (seconds >= MAX_SECONDS) recorder.current?.stop()
    }, 250)
    cleanup.current = () => {
      clearInterval(timer)
      cancelAnimationFrame(frame)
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
        setState({ step: 'idle' })
        return
      }
      setState({ step: 'transcribing' })
      try {
        const blob = new Blob(parts, { type: rec.mimeType || 'audio/webm' })
        const sound = await prepareRecording(new File([blob], 'dictee.webm', { type: blob.type }))
        if (sound.durationS < 0.5) return
        const text = await window.mdeko.assistant.dictate(sound.chunks, sound.durationS)
        if (text.trim()) onText(text.trim())
        else onError('Je n’ai rien entendu : rapprochez-vous du micro et réessayez.')
      } catch (e) {
        onError(cleanError(e))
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
  if (state.step === 'transcribing') {
    return (
      <span className="dictation is-transcribing">
        <span className="assistant-dots" />
        J’écris ce que vous avez dit…
      </span>
    )
  }
  return (
    <button type="button" className="dictation-mic" title="Dicter" disabled={disabled} onClick={() => void start()}>
      <Icon name="mic" size={18} />
    </button>
  )
}
