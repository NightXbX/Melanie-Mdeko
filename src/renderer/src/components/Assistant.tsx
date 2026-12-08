import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { engineName } from '@shared/api'
import type { ChatImage, ChatMark, ChatMessageView, ChatSummary, RecordingView } from '@shared/assistant'
import { useApp, useUndoHandler } from '../app-context'
import { durationLabel, isAudio, prepareRecording } from '../lib/audio'
import { uploadDrop } from '../lib/images'
import { useRestartGuard } from '../lib/restart-guard'
import { DictationButton } from './DictationButton'
import { Icon } from './Icon'
import { MarkupLayer, strokesToPng, type MarkupShape, type Stroke } from './project/MarkupLayer'
import { markdownToHtml } from './RichText'

const MARKS_WIDTH = 2048 // largeur du calque des repères rouges (celle de l'image envoyée au moteur)

const appendText = (base: string, text: string) => (base.trim() ? (text ? `${base.trimEnd()} ${text}` : base) : text)

// Assistant : discussions avec l'IA. Dans un projet, elle connaît tout le projet (relu à chaque message) et
// son mémo ; les vocaux importés y sont transcrits. Sans projet : discussions générales.

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const IDEAS_PROJECT = [
  'Rédige le compte-rendu de la réunion à partir du dernier vocal.',
  'Propose un texte « Vos envies » pour ce projet.',
  'Fais la liste de ce qu’il reste à choisir dans la shopping list.',
  'Prépare un mail au client pour lui présenter le design book.',
  'Ajoute au calendrier un rendez-vous avec le client jeudi à 14 h.'
]
const IDEAS_GENERAL = [
  'Aide-moi à rédiger un mail à un artisan pour demander un devis.',
  'Quelles questions poser lors d’un premier rendez-vous client ?',
  'Reformule ce texte pour qu’il soit plus professionnel :',
  'Qu’est-ce que j’ai de prévu cette semaine ?'
]

// Image jointe au message en préparation, avec ses repères rouges éventuels.
interface DraftImage {
  id: number
  url: string
  strokes?: Stroke[]
  ratio?: number // hauteur / largeur
}

interface Pending {
  text: string
  images: DraftImage[]
}

// Discussions rangées comme dans ChatGPT : aujourd'hui, hier, la semaine, le mois, avant.
function dayGroup(iso: string): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(new Date()) - day(new Date(iso))) / 86_400_000)
  if (days <= 0) return 'Aujourd’hui'
  if (days === 1) return 'Hier'
  if (days < 7) return '7 derniers jours'
  if (days < 30) return '30 derniers jours'
  return 'Plus ancien'
}

export function Assistant({ projectId, onReportChanged }: { projectId: number | null; onReportChanged?: () => void }) {
  const { notify } = useApp()
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [chatId, setChatId] = useState<number | null>(null)
  const [messages, setMessages] = useState<ChatMessageView[]>([])
  const [draft, setDraft] = useState<Pending>({ text: '', images: [] })
  const [busy, setBusy] = useState<string | null>(null) // « L'assistant écrit… », « Transcription… »
  // Une question tapée mais pas envoyée, ou une réponse en cours : pas de redémarrage pour une mise à jour.
  useRestartGuard(!!busy || !!draft.text.trim() || draft.images.length > 0)
  const [error, setError] = useState<string | null>(null)
  const [recordings, setRecordings] = useState<RecordingView[]>([])
  const [shownTranscript, setShownTranscript] = useState<RecordingView | null>(null)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [dropping, setDropping] = useState(false)
  const thread = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const dictationBase = useRef<string | null>(null) // texte tapé avant la dictée en cours

  const loadChats = useCallback(async () => {
    const list = await window.mdeko.assistant.listChats(projectId)
    setChats(list)
    return list
  }, [projectId])

  const loadRecordings = useCallback(async () => {
    if (projectId !== null) setRecordings(await window.mdeko.assistant.recordings(projectId))
  }, [projectId])

  useEffect(() => {
    void loadChats().then((list) => setChatId(list[0]?.id ?? null))
    void loadRecordings()
  }, [loadChats, loadRecordings])

  useEffect(() => {
    setError(null)
    if (chatId === null) setMessages([])
    else void window.mdeko.assistant.messages(chatId).then(setMessages)
  }, [chatId])

  // Toujours en bas de la discussion quand un message arrive.
  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: 'smooth' })
  }, [messages, busy])

  const ensureChat = async (): Promise<number> => {
    if (chatId !== null) return chatId
    const chat = await window.mdeko.assistant.createChat(projectId)
    setChats((c) => [chat, ...c])
    setChatId(chat.id)
    return chat.id
  }

  const newChat = async () => {
    const chat = await window.mdeko.assistant.createChat(projectId)
    setChats((c) => [chat, ...c])
    setChatId(chat.id)
    setMessages([])
    input.current?.focus()
  }

  const send = async (text = draft.text) => {
    if (busy || (!text.trim() && !draft.images.length)) return
    const id = await ensureChat()
    const images = draft.images
    // Moteur choisi dans la retouche : seulement pour une retouche (sinon le moteur par défaut).
    const engine = marking !== null || images.some((i) => i.strokes?.length) ? imageModel : null
    setDraft({ text: '', images: [] })
    setMarking(null)
    setError(null)
    // Le message de Mélanie s'affiche tout de suite.
    setMessages((m) => [...m, { id: -1, role: 'user', content: text.trim(), images, recording: null, costCents: 0, createdAt: '' }])
    const retouch = images.some((i) => i.strokes?.length)
    setBusy(retouch ? 'Retouche en cours… environ une minute' : 'L’assistant écrit…')
    try {
      const marks: ChatMark[] = []
      for (const img of images) {
        if (img.strokes?.length) marks.push({ imageId: img.id, overlay: await strokesToPng(img.strokes, MARKS_WIDTH, img.ratio ?? 9 / 16) })
      }
      await window.mdeko.assistant.send(id, text, images.map((i) => i.id), marks, engine)
    } catch (e) {
      setError(cleanError(e))
      setDraft({ text, images })
    } finally {
      setBusy(null)
      setMessages(await window.mdeko.assistant.messages(id))
      void loadChats()
    }
  }

  const addFiles = async (files: File[]) => {
    const audio = files.filter(isAudio)
    const pictures = files.filter((f) => f.type.startsWith('image/'))
    if (pictures.length) {
      const uploaded = await uploadDrop({ files: pictures, url: null })
      setDraft((d) => ({ ...d, images: [...d.images, ...uploaded] }))
    }
    for (const file of audio) await importRecording(file)
  }

  const importRecording = async (file: File) => {
    if (projectId === null) {
      notify('Les vocaux s’importent dans la discussion d’un projet')
      return
    }
    setError(null)
    setBusy(`Lecture du vocal « ${file.name} »…`)
    try {
      const recording = await prepareRecording(file)
      setBusy(`Transcription de « ${recording.name} » (${durationLabel(recording.durationS)}) : environ ${Math.max(1, Math.ceil(recording.durationS / 600))} min…`)
      const id = await ensureChat()
      await window.mdeko.assistant.addRecording(projectId, recording, id)
      setMessages(await window.mdeko.assistant.messages(id))
      void loadChats()
      notify('Vocal transcrit')
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(null)
      void loadRecordings()
    }
  }

  const useAsReport = async (content: string) => {
    if (projectId === null) return
    const project = await window.mdeko.projects.get(projectId)
    let mode: 'replace' | 'append' = 'replace'
    if (project?.report.trim()) {
      const replace = await window.mdeko.confirm(
        'Remplacer le compte-rendu actuel ?',
        'Le compte-rendu du projet contient déjà du texte. « Remplacer » le remplace par cette réponse ; « Annuler » l’ajoute à la suite.',
        'Remplacer'
      )
      mode = replace ? 'replace' : 'append'
    }
    await window.mdeko.assistant.useAsReport(projectId, content, mode)
    onReportChanged?.()
    notify(mode === 'replace' ? 'Compte-rendu remplacé (étape « Compte-rendu »)' : 'Ajouté à la fin du compte-rendu')
  }

  const deleteChat = async (chat: ChatSummary) => {
    const ok = await window.mdeko.confirm(`Supprimer la discussion « ${chat.title} » ?`, 'Ses messages ne seront plus affichés.', 'Supprimer')
    if (!ok) return
    await window.mdeko.assistant.deleteChat(chat.id)
    const list = await loadChats()
    if (chat.id === chatId) setChatId(list[0]?.id ?? null)
  }

  const [renaming, setRenaming] = useState<{ id: number; title: string } | null>(null)
  const renameChat = (chat: ChatSummary) => setRenaming({ id: chat.id, title: chat.title })
  const finishRename = async () => {
    if (!renaming) return
    setRenaming(null)
    if (renaming.title.trim()) await window.mdeko.assistant.renameChat(renaming.id, renaming.title)
    void loadChats()
  }

  const ideas = projectId === null ? IDEAS_GENERAL : IDEAS_PROJECT

  // Image vue en grand : toutes les images de la discussion, dans l'ordre, pour passer de l'une à l'autre.
  const [viewed, setViewed] = useState<number | null>(null)
  const allImages = messages.flatMap((m) => m.images.map((img) => ({ ...img, fromAssistant: m.role === 'assistant' })))

  // Image en cours d'annotation (identifiant d'une image jointe) : l'éditeur de retouche est ouvert.
  const [marking, setMarking] = useState<number | null>(null)
  const [imageModel, setImageModel] = useState<string | null>(null) // null : le moteur d'images par défaut
  const markedImage = draft.images.find((i) => i.id === marking) ?? null
  const updateImage = (id: number, change: Partial<DraftImage>) =>
    setDraft((d) => ({ ...d, images: d.images.map((i) => (i.id === id ? { ...i, ...change } : i)) }))

  // « Retoucher » : comme dans ChatGPT, l'image s'ouvre en grand pour encadrer la zone à modifier.
  // Une copie annotée est retouchée à partir de son original (sans les traits rouges).
  const retouch = (img: ChatImage) => {
    const target = img.source ?? img
    setDraft((d) => (d.images.some((i) => i.id === target.id) ? d : { ...d, images: [...d.images, { id: target.id, url: target.url }] }))
    setMarking(target.id)
  }

  const addAsRender = async (imageId: number) => {
    if (projectId === null) return
    await window.mdeko.assistant.addAsRender(projectId, imageId)
    onReportChanged?.()
    notify('Ajoutée aux plans 3D du projet')
  }

  return (
    <div
      className={`assistant${dropping ? ' is-dropping' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDropping(false)
        void addFiles([...e.dataTransfer.files])
      }}
    >
      <aside className="assistant-side">
        <button type="button" className="button button-primary" onClick={() => void newChat()}>
          <Icon name="plus" size={14} />
          Nouvelle discussion
        </button>
        <div className="assistant-chats">
          {chats.map((c, i) => (
            <div key={c.id} className="assistant-chat-row">
              {(i === 0 || dayGroup(c.updatedAt) !== dayGroup(chats[i - 1].updatedAt)) && <h4 className="assistant-chat-group">{dayGroup(c.updatedAt)}</h4>}
              <div className={`assistant-chat${c.id === chatId ? ' is-selected' : ''}`}>
                {renaming?.id === c.id ? (
                  <input
                    className="assistant-rename"
                    autoFocus
                    value={renaming.title}
                    onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                    onBlur={() => void finishRename()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void finishRename()
                      if (e.key === 'Escape') setRenaming(null)
                    }}
                  />
                ) : (
                  <button type="button" className="assistant-chat-title" onClick={() => setChatId(c.id)} onDoubleClick={() => renameChat(c)}>
                    {c.title}
                  </button>
                )}
                <button type="button" className="assistant-icon" title="Renommer" onClick={() => renameChat(c)}>
                  <Icon name="pencil" size={13} />
                </button>
                <button type="button" className="assistant-icon" title="Supprimer" onClick={() => void deleteChat(c)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          ))}
          {!chats.length && <p className="section-note">Aucune discussion pour l’instant.</p>}
        </div>
        {projectId !== null && (
          <div className="assistant-recordings">
            <h4>Vocaux du projet</h4>
            {recordings.map((r) => (
              <div key={r.id} className="assistant-recording">
                <button type="button" className="assistant-chat-title" onClick={() => setShownTranscript(r)}>
                  {r.name}
                  <small>{[durationLabel(r.durationS), r.transcript ? null : 'non transcrit'].filter(Boolean).join(' · ')}</small>
                </button>
                <button
                  type="button"
                  className="assistant-icon"
                  title="Supprimer"
                  onClick={async () => {
                    if (!(await window.mdeko.confirm(`Supprimer le vocal « ${r.name} » ?`, 'Sa transcription ne sera plus utilisée par l’assistant.', 'Supprimer'))) return
                    await window.mdeko.assistant.deleteRecording(r.id)
                    void loadRecordings()
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
            <label className="button">
              Importer un vocal…
              <input type="file" accept="audio/*,.m4a" hidden onChange={(e) => e.target.files?.[0] && void importRecording(e.target.files[0])} />
            </label>
            <p className="section-note">Sur le Mac, les vocaux de l’iPhone sont dans l’app Dictaphone : glissez-les ici.</p>
          </div>
        )}
        <button type="button" className="button button-plain" onClick={() => setMemoryOpen(true)}>
          {projectId === null ? 'Mémo de l’entreprise…' : 'Mémo du projet…'}
        </button>
      </aside>

      <section className="assistant-main">
        <div className="assistant-thread" ref={thread}>
          {!messages.length && !busy && (
            <div className="assistant-empty">
              <h3>{projectId === null ? 'Posez votre question' : 'L’assistant connaît ce projet'}</h3>
              <p className="section-note">
                {projectId === null
                  ? 'Comme dans ChatGPT : écrivez, joignez des images, demandez une retouche.'
                  : 'Client, pièces, shopping list, teintes, compte-rendu et vocaux : il les relit à chaque message. Glissez un vocal ou une image ici.'}
              </p>
              <div className="assistant-ideas">
                {ideas.map((idea) => (
                  <button key={idea} type="button" className="ai-idea" onClick={() => setDraft((d) => ({ ...d, text: idea }))}>
                    {idea}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={m.id === -1 ? `pending-${i}` : m.id} className={`assistant-message is-${m.role}`}>
              {m.recording && (
                <button type="button" className="assistant-recording-chip" onClick={() => setShownTranscript(recordings.find((r) => r.id === m.recording!.id) ?? null)}>
                  🎙 Vocal « {m.recording.name} » transcrit — voir le texte
                </button>
              )}
              {m.content &&
                (m.role === 'assistant' ? (
                  <div className="assistant-text" dangerouslySetInnerHTML={{ __html: markdownToHtml(m.content) }} />
                ) : (
                  <div className="assistant-text">{m.content}</div>
                ))}
              {m.images.length > 0 && (
                <div className="assistant-images">
                  {m.images.map((img) => (
                    <figure key={img.id}>
                      <img src={img.url} alt="" className="assistant-zoomable" onClick={() => setViewed(img.id)} />
                      <figcaption>
                        <button type="button" className="button button-plain" onClick={() => setViewed(img.id)}>
                          Voir en grand
                        </button>
                        <button type="button" className="button button-plain" onClick={() => retouch(img)}>
                          Retoucher
                        </button>
                        {projectId !== null && m.role === 'assistant' && (
                          <button type="button" className="button button-plain" onClick={() => void addAsRender(img.id)}>
                            Ajouter aux plans 3D
                          </button>
                        )}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
              {m.role === 'assistant' && m.content && (
                <div className="assistant-actions">
                  <button
                    type="button"
                    className="button button-plain"
                    onClick={() => {
                      void navigator.clipboard.writeText(m.content)
                      notify('Texte copié')
                    }}
                  >
                    Copier
                  </button>
                  {projectId !== null && (
                    <button type="button" className="button button-plain" onClick={() => void useAsReport(m.content)}>
                      Mettre dans le compte-rendu
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
          {busy && (
            <div className="assistant-message is-assistant is-busy">
              <span className="assistant-dots" />
              {busy}
              <button type="button" className="button button-plain" onClick={() => void window.mdeko.assistant.cancel()}>
                Arrêter
              </button>
            </div>
          )}
          {error && <p className="editor-error">{error}</p>}
        </div>

        <div className="assistant-composer">
          <div className="assistant-box">
            {draft.images.length > 0 && (
              <div className="assistant-attachments">
                {draft.images.map((img) => (
                  <span key={img.id} className="assistant-attachment">
                    <button type="button" className="assistant-attachment-image" title="Encadrer en rouge ce qu’il faut modifier" onClick={() => setMarking(img.id)}>
                      <img src={img.url} alt="" />
                      {(img.strokes?.length ?? 0) > 0 && <span className="ai-ref-marked" />}
                    </button>
                    <button
                      type="button"
                      className="assistant-attachment-remove"
                      title="Retirer"
                      onClick={() => setDraft((d) => ({ ...d, images: d.images.filter((i) => i.id !== img.id) }))}
                    >
                      <Icon name="xmark" size={10} />
                    </button>
                  </span>
                ))}
                <span className="assistant-attachments-note">Cliquez sur une image pour encadrer en rouge ce qu’il faut modifier.</span>
              </div>
            )}
            <div className="assistant-input">
              <label className="assistant-icon" title="Joindre une image ou un vocal">
                <Icon name="plus" />
                <input
                  type="file"
                  multiple
                  accept={projectId === null ? 'image/*' : 'image/*,audio/*,.m4a'}
                  hidden
                  onChange={(e) => {
                    void addFiles([...(e.target.files ?? [])])
                    e.target.value = ''
                  }}
                />
              </label>
              <textarea
                ref={input}
                rows={Math.min(8, Math.max(2, draft.text.split('\n').length))}
                value={draft.text}
                readOnly={dictationBase.current !== null}
                placeholder={projectId === null ? 'Écrivez votre question…' : 'Demandez quelque chose sur ce projet…'}
                onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files]
                  if (files.length) {
                    e.preventDefault()
                    void addFiles(files)
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <DictationButton
                disabled={!!busy}
                onError={setError}
                onLive={(text) => {
                  // Le texte s'écrit à la suite de ce qui était déjà tapé ; dictée annulée = champ remis comme avant.
                  if (dictationBase.current === null) {
                    if (text === null) return
                    dictationBase.current = draft.text
                  }
                  const base = dictationBase.current
                  if (text === null) dictationBase.current = null
                  setDraft((d) => ({ ...d, text: text === null ? base : appendText(base, text) }))
                }}
                onText={(text) => {
                  const base = dictationBase.current ?? draft.text
                  dictationBase.current = null
                  setDraft((d) => ({ ...d, text: appendText(base, text) }))
                  input.current?.focus()
                }}
              />
              <button
                type="button"
                className="assistant-send"
                title="Envoyer (Entrée)"
                disabled={!!busy || (!draft.text.trim() && !draft.images.length)}
                onClick={() => void send()}
              >
                <Icon name="arrowUp" size={18} />
              </button>
            </div>
          </div>
          <p className="section-note">Entrée pour envoyer, Maj + Entrée pour aller à la ligne. Le micro permet de dicter : parlez naturellement, le texte s’écrit au fil de vos phrases puis se met au propre, à relire avant d’envoyer.</p>
        </div>
      </section>

      {shownTranscript && <TranscriptSheet recording={shownTranscript} onClose={() => setShownTranscript(null)} />}
      {memoryOpen && <MemorySheet projectId={projectId} onClose={() => setMemoryOpen(false)} />}
      {viewed !== null && allImages.some((i) => i.id === viewed) && (
        <ImageViewer
          images={allImages}
          current={viewed}
          onChange={setViewed}
          onClose={() => setViewed(null)}
          onRetouch={(img) => {
            retouch(img)
            setViewed(null)
          }}
          onAddAsRender={projectId === null ? null : (id) => void addAsRender(id)}
        />
      )}
      {markedImage && (
        <RetouchEditor
          image={markedImage}
          text={draft.text}
          busy={!!busy}
          engine={imageModel}
          onEngine={setImageModel}
          onText={(text) => setDraft((d) => ({ ...d, text }))}
          onChange={(change) => updateImage(markedImage.id, change)}
          onSend={() => void send()}
          onClose={() => setMarking(null)}
        />
      )}
    </div>
  )
}

// Image en grand, sur toute la fenêtre. Clic sur l'image : taille réelle (on se déplace en faisant défiler),
// nouveau clic : l'image entière. Flèches pour passer d'une image à l'autre, Échap pour fermer.
function ImageViewer({
  images,
  current,
  onChange,
  onClose,
  onRetouch,
  onAddAsRender
}: {
  images: (ChatImage & { fromAssistant: boolean })[]
  current: number
  onChange(id: number): void
  onClose(): void
  onRetouch(img: ChatImage): void
  onAddAsRender: ((id: number) => void) | null
}) {
  const index = images.findIndex((i) => i.id === current)
  const img = images[index]
  const [zoomed, setZoomed] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const go = (step: number) => {
    const next = images[index + step]
    if (next) {
      setZoomed(false)
      onChange(next.id)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === 'ArrowRight') go(1)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // En taille réelle, on garde sous le pointeur l'endroit cliqué.
  const toggleZoom = (e: ReactMouseEvent<HTMLImageElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const fx = (e.clientX - box.left) / box.width
    const fy = (e.clientY - box.top) / box.height
    const zoomIn = !zoomed
    setZoomed(zoomIn)
    if (!zoomIn) return
    requestAnimationFrame(() => {
      const el = stage.current
      const picture = el?.querySelector('img')
      if (!el || !picture) return
      el.scrollLeft = fx * picture.offsetWidth - (e.clientX - el.getBoundingClientRect().left)
      el.scrollTop = fy * picture.offsetHeight - (e.clientY - el.getBoundingClientRect().top)
    })
  }

  return (
    <div className="image-viewer">
      <div ref={stage} className={`image-viewer-stage${zoomed ? ' is-zoomed' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <img src={img.url} alt="" draggable={false} onClick={toggleZoom} />
      </div>
      <div className="slideshow-controls">
        <button type="button" disabled={index <= 0} onClick={() => go(-1)}>
          ‹ Précédente
        </button>
        <span>
          {index + 1} / {images.length}
        </span>
        <button type="button" disabled={index >= images.length - 1} onClick={() => go(1)}>
          Suivante ›
        </button>
        <button type="button" onClick={() => setZoomed((z) => !z)}>
          {zoomed ? 'Image entière' : 'Taille réelle'}
        </button>
        <button type="button" onClick={() => onRetouch(img)}>
          Retoucher
        </button>
        {onAddAsRender && img.fromAssistant && (
          <button type="button" onClick={() => onAddAsRender(img.id)}>
            Ajouter aux plans 3D
          </button>
        )}
        <button type="button" className="slideshow-quit" onClick={onClose}>
          Fermer
        </button>
      </div>
    </div>
  )
}

// Retouche façon ChatGPT : l'image en grand, on encadre (ou entoure) en rouge ce qu'il faut modifier,
// puis on écrit la demande en bas. Les traits restent sur l'image jointe tant que le message n'est pas parti.
function RetouchEditor({
  image,
  text,
  busy,
  engine,
  onEngine,
  onText,
  onChange,
  onSend,
  onClose
}: {
  image: DraftImage
  text: string
  busy: boolean
  engine: string | null
  onEngine(model: string): void
  onText(text: string): void
  onChange(change: Partial<DraftImage>): void
  onSend(): void
  onClose(): void
}) {
  const img = useRef<HTMLImageElement>(null)
  const [shape, setShape] = useState<MarkupShape>('rect')
  const [models, setModels] = useState<string[]>([])
  const strokes = image.strokes ?? []
  const current = engine && models.includes(engine) ? engine : models[0]

  // Moteurs d'images des Réglages : le premier par défaut, l'autre au choix.
  useEffect(() => {
    void window.mdeko.ai.status().then((s) => setModels(s.settings.models), () => setModels([]))
  }, [])
  const undo = () => onChange({ strokes: strokes.slice(0, -1) })

  // ⌘Z retire le dernier cadre ou trait.
  useUndoHandler(() => {
    if (!strokes.length) return false
    undo()
    return true
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const canSend = !busy && !!text.trim()

  return (
    <div className="retouch-editor">
      <div className="retouch-bar">
        <div className="retouch-tools">
          <button type="button" className={shape === 'rect' ? 'is-active' : ''} onClick={() => setShape('rect')}>
            <Icon name="frame" size={15} />
            Encadrer
          </button>
          <button type="button" className={shape === 'free' ? 'is-active' : ''} onClick={() => setShape('free')}>
            <Icon name="pencil" size={15} />
            Entourer
          </button>
          <button type="button" disabled={!strokes.length} onClick={undo}>
            <Icon name="undo" size={15} />
            Annuler le dernier
          </button>
          <button type="button" disabled={!strokes.length} onClick={() => onChange({ strokes: [] })}>
            Tout effacer
          </button>
        </div>
        {models.length > 1 && (
          <div className="retouch-tools">
            <span className="retouch-label">Moteur</span>
            {models.map((m) => (
              <button key={m} type="button" className={m === current ? 'is-active' : ''} disabled={busy} onClick={() => onEngine(m)}>
                {engineName(m)}
              </button>
            ))}
          </div>
        )}
        <button type="button" onClick={onClose}>
          Fermer
        </button>
      </div>

      <div className="retouch-stage">
        <div className="retouch-picture">
          <img
            ref={img}
            src={image.url}
            alt=""
            draggable={false}
            onLoad={(e) => onChange({ ratio: e.currentTarget.naturalHeight / e.currentTarget.naturalWidth })}
          />
          <MarkupLayer image={img} strokes={strokes} active={!busy} shape={shape} onChange={(s) => onChange({ strokes: s })} />
        </div>
      </div>

      <div className="retouch-prompt">
        <p>
          {strokes.length
            ? 'Décrivez maintenant ce qu’il faut faire dans la zone en rouge.'
            : shape === 'rect'
              ? 'Tracez un cadre rouge autour de ce que vous voulez modifier, puis décrivez la modification.'
              : 'Entourez en rouge ce que vous voulez modifier, puis décrivez la modification.'}
        </p>
        <div className="assistant-box">
          <div className="assistant-input">
            <textarea
              autoFocus
              rows={Math.min(5, Math.max(1, text.split('\n').length))}
              value={text}
              placeholder="Par exemple : remplace ce fauteuil par un fauteuil en velours vert"
              onChange={(e) => onText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (canSend) onSend()
                }
              }}
            />
            <button type="button" className="assistant-send" title="Envoyer (Entrée)" disabled={!canSend} onClick={onSend}>
              <Icon name="arrowUp" size={18} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function TranscriptSheet({ recording, onClose }: { recording: RecordingView; onClose(): void }) {
  const { notify } = useApp()
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet sheet-large" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="sheet-head">
          <h2>Vocal « {recording.name} »</h2>
          <div className="detail-actions">
            <button
              type="button"
              className="button"
              disabled={!recording.transcript}
              onClick={() => {
                void navigator.clipboard.writeText(recording.transcript ?? '')
                notify('Transcription copiée')
              }}
            >
              Copier
            </button>
            <button type="button" className="button button-primary" onClick={onClose}>
              Fermer
            </button>
          </div>
        </div>
        <div className="assistant-transcript">{recording.transcript || 'Ce vocal n’a pas pu être transcrit. Supprimez-le et importez-le à nouveau.'}</div>
      </div>
    </div>
  )
}

function MemorySheet({ projectId, onClose }: { projectId: number | null; onClose(): void }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    void window.mdeko.assistant.memory(projectId).then(setText)
  }, [projectId])
  if (text === null) return null
  const save = async () => {
    await window.mdeko.assistant.saveMemory(projectId, text)
    onClose()
  }
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="sheet-head">
          <h2>{projectId === null ? 'Mémo de l’entreprise' : 'Mémo du projet'}</h2>
          <div className="detail-actions">
            <button type="button" className="button" onClick={onClose}>
              Annuler
            </button>
            <button type="button" className="button button-primary" onClick={() => void save()}>
              Enregistrer
            </button>
          </div>
        </div>
        <p className="section-note">
          {projectId === null
            ? 'Ce que l’assistant doit savoir de votre entreprise : il le relit dans toutes les discussions.'
            : 'Ce que l’assistant a retenu de ce projet (il le complète tout seul). Vous pouvez le corriger.'}
        </p>
        <label className="field">
          <textarea rows={14} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        </label>
      </div>
    </div>
  )
}
