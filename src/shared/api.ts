// Contrat entre le processus principal et l'interface (exposé via le preload).
import type { AssistantApi, PriceCheckProgress } from './assistant'
import type { CalendarApi } from './calendar'
import type { BookAdjustment, DeletedNote, ObjectKind, ObjectStyle, Page } from './book'
import type { CropRect } from './crop'
import type {
  Artisan,
  BookFormat,
  DesignerSettings,
  DocumentKind,
  MailRequest,
  Paint,
  Project,
  ProjectPatch,
  ProjectSummary,
  RenderSection
} from './projects'

export interface AppInfo {
  version: string
  platform: string
  dataDir: string
  schemaVersion: number
  lastBackupAt: string | null
}

export type PriceKind = 'fixed' | 'from' | 'per_m2' | 'per_roll' | 'on_quote' | 'unknown'
export type LinkStatus = 'unchecked' | 'ok' | 'gone' | 'unverifiable'
export type ArticleSort = 'relevance' | 'category' | 'recent' | 'price_asc' | 'price_desc' | 'name'

export interface Price {
  cents: number | null
  kind: PriceKind
  text: string | null
}

export interface ArticleCard {
  id: number
  name: string
  price: Price
  supplier: string | null
  thumbnailUrl: string | null
  description: string | null
}

export interface ArticleDetail extends ArticleCard {
  family: string | null
  category: string | null
  url: string | null
  dimensions: string | null
  colorMaterial: string | null
  privateNote: string | null
  linkStatus: LinkStatus
  imageUrls: string[]
  tags: string[]
}

export interface ArticleFilters {
  familyId?: number
  categoryId?: number
  supplierIds?: number[]
  priceMinCents?: number
  priceMaxCents?: number
}

export interface ArticleQuery {
  text: string
  filters: ArticleFilters
  sort: ArticleSort
  offset: number
  limit: number
}

export interface ArticlePage {
  items: ArticleCard[]
  total: number
}

export interface FacetCount {
  id: number
  name: string
  count: number
}

export interface FamilyFacet extends FacetCount {
  categories: FacetCount[]
}

export interface ArticleFacets {
  families: FamilyFacet[]
  suppliers: FacetCount[]
}

// --- Projets ---

export interface ProjectsApi {
  list(): Promise<ProjectSummary[]>
  create(clientTitle: string, clientName: string, kind?: DocumentKind): Promise<number>
  get(id: number): Promise<Project | null>
  update(id: number, patch: ProjectPatch): Promise<void>
  // Copie complète pour un autre client ou un autre document (design book ↔ devis) ; renvoie le nouveau projet.
  duplicate(id: number, target: { clientTitle: string; clientName: string; kind: DocumentKind }): Promise<number>
  trash(id: number): Promise<void>
  restore(id: number): Promise<void>
  setRooms(id: number, names: string[]): Promise<void>
  addRenders(id: number, imageIds: number[], section: RenderSection): Promise<void>
  updateRender(renderId: number, patch: { section?: RenderSection; insetImageId?: number | null; caption?: string | null }): Promise<void>
  removeRender(renderId: number): Promise<void>
  replaceRenderImage(renderId: number, imageId: number): Promise<void>
  // Image rognée à la place de l'image montrée ; les repères suivent le cadre.
  cropRender(renderId: number, imageId: number): Promise<void>
  addMarker(renderId: number, articleId: number, x: number, y: number): Promise<number>
  moveMarker(markerId: number, x: number, y: number): Promise<void>
  removeMarker(markerId: number): Promise<void>
  reorder(table: 'renders' | 'needs', ids: number[]): Promise<void>
  addNeed(id: number, articleId: number, roomId?: number | null): Promise<number>
  setNeedRoom(needId: number, roomId: number | null): Promise<void>
  setNeedChoice(needId: number, articleId: number): Promise<void>
  setNeedAlternatives(needId: number, articleIds: number[]): Promise<void>
  setNeedImages(needId: number, imageIds: number[]): Promise<void>
  removeNeed(needId: number): Promise<void>
  // Copie du besoin dans cette pièce (null : sans pièce) ; renvoie l'identifiant de la copie.
  duplicateNeed(needId: number, roomId: number | null): Promise<number>
  setNeedQuantity(needId: number, quantity: number): Promise<void>
  setTrendImages(id: number, imageIds: number[]): Promise<void>
  listInspirationImages(): Promise<{ id: number; url: string; title: string }[]>
  listPaints(): Promise<Paint[]>
  createPaint(paint: Omit<Paint, 'id' | 'promoCode'>): Promise<number>
  updatePaint(paintId: number, paint: Omit<Paint, 'id' | 'promoCode'>): Promise<void>
  deletePaint(paintId: number): Promise<void>
  countPaintProjects(paintId: number): Promise<number>
  updatePaintBrand(from: string, to: { name: string; promoCode: string | null }): Promise<void>
  listArtisans(): Promise<Artisan[]>
  saveArtisan(artisan: Omit<Artisan, 'id'> & { id: number | null }): Promise<number>
  setLinks(id: number, table: 'project_paints' | 'project_artisans', ids: number[]): Promise<void>
  getSettings(): Promise<DesignerSettings>
  saveSettings(settings: Partial<Omit<DesignerSettings, 'reviewQrUrl'>> & { reviewQrImageId?: number }): Promise<void>
  pages(id: number): Promise<Page[]>
  editText(id: number, key: string, text: string): Promise<void>
  addNote(id: number, pageKey: string, x: number, y: number): Promise<number>
  // pageKey : l'objet passe sur une autre page du book (glissé au-dessus ou en dessous).
  moveNote(noteId: number, x: number, y: number, w?: number, h?: number, pageKey?: string): Promise<void>
  copyNote(id: number, noteId: number, pageKey: string, x: number, y: number): Promise<number | null>
  // Objet inséré depuis la barre d'outils de l'aperçu (texte, image, forme) ; renvoie son identifiant d'annotation.
  addObject(
    id: number,
    pageKey: string,
    kind: ObjectKind,
    at?: { x?: number; y?: number; w?: number; h?: number; imageId?: number; ratio?: number; text?: string; style?: ObjectStyle }
  ): Promise<number>
  styleNote(noteId: number, style: ObjectStyle, replace?: boolean): Promise<ObjectStyle>
  // Renvoie l'ajustement d'avant, pour ⌘Z (restoreAdjustment).
  adjust(id: number, pageKey: string, elementId: string, patch: BookAdjustment | null): Promise<BookAdjustment | null>
  restoreAdjustment(id: number, pageKey: string, elementId: string, adjustment: BookAdjustment | null): Promise<void>
  resetPage(id: number, pageKey: string): Promise<void>
  setPageHidden(id: number, pageKey: string, hidden: boolean): Promise<void>
  deleteNote(noteId: number): Promise<DeletedNote | null>
  restoreNote(note: DeletedNote): Promise<void>
  export(id: number, format: BookFormat): Promise<string | null> // null : enregistrement annulé
  // Crée le book (rangé dans le dossier du projet) et prépare le mail dans Mail ; renvoie les fichiers joints.
  prepareMail(id: number, mail: MailRequest): Promise<{ files: string[]; inMail: boolean }>
  openFolder(id: number): Promise<void>
}

// --- Import depuis HomeByMe ---

// Objet d'un projet HomeByMe : produit du catalogue HomeByMe ou objet du contenu communautaire.
export interface HbmObject {
  key: string // « product:<id> » ou « community:<id> »
  kind: 'product' | 'community'
  name: string
  brand: string | null
  url: string | null // page du produit chez le vendeur
  description: string | null
  imageUrl: string | null
  size: string | null // « 200 × 90 × 75 cm »
  rooms: { name: string | null; count: number }[] // pièce HomeByMe (null : pièce sans nom) et nombre posé
}

export interface HbmPreviewObject extends HbmObject {
  article: ArticleCard | null // article de la shopping list déjà associé (mémorisé, ou même lien)
  remembered: boolean // association retenue lors d'un import précédent
  ignored: boolean // écarté lors d'un import précédent
  suggestions: ArticleCard[] // articles au nom proche (objets de la communauté)
}

export interface HbmPreview {
  title: string
  objects: HbmPreviewObject[]
}

export interface HomeByMeApi {
  read(projectId: number, url: string): Promise<HbmPreview>
  // Retient le choix de Mélanie pour cet objet HomeByMe, pour les prochains projets.
  remember(key: string, articleId: number | null, ignored: boolean): Promise<void>
  // Catégorie probable d'un nouvel article, d'après les articles de la shopping list au nom proche.
  guessCategory(name: string): Promise<number | null>
}

export const HOMEBYME_METHODS = ['read', 'remember', 'guessCategory'] as const satisfies readonly (keyof HomeByMeApi)[]

// --- Assistant IA (retouche des rendus) ---

export interface AiSettings {
  models: string[] // moteurs d'images : le premier par défaut, le second au choix
  capCents: number // plafond de dépense du mois (images, discussion, vocaux et vérifications ensemble)
  chatModel: string // modèle de l'assistant (discussion, comptes-rendus, vérification des prix)
  audioModel: string // modèle qui transcrit les vocaux
  companyMemory: string // ce que l'assistant doit savoir de l'entreprise (relu à chaque discussion)
}

export interface AiStatus {
  hasKey: boolean
  canStoreKey: boolean // le Trousseau (Mac) ou le coffre de Windows est disponible
  settings: AiSettings
  spentCents: number // ce mois-ci
  creditCents: number | null // crédit restant sur le compte OpenRouter (null : inconnu)
  estimates: Record<string, number> // coût probable d'une image, par moteur
  score: { model: string; kept: number; proposed: number }[]
}

// Nom d'un moteur d'images tel que Mélanie le connaît.
export function engineName(model: string): string {
  if (model.startsWith('openai/')) return 'ChatGPT Image'
  if (model.startsWith('google/')) return 'Nano Banana'
  return model.slice(model.indexOf('/') + 1)
}

// Image proposée par le moteur choisi.
export interface AiProposal {
  versionId: number | null
  imageUrl: string | null
  costCents: number
  error: string | null
}

export interface AiVersion {
  id: number | null // null : l'original
  imageUrl: string
  prompt: string | null
  createdAt: string | null
  active: boolean
}

// Traits rouges dessinés par Mélanie sur le rendu ou sur une image de référence (calque PNG transparent).
export interface AiMark {
  target: 'render' | number // le rendu, ou l'identifiant de l'image de référence
  overlay: Uint8Array
}

export interface AiApi {
  status(): Promise<AiStatus>
  setKey(key: string | null): Promise<void>
  saveSettings(settings: Partial<AiSettings>): Promise<void>
  listModels(): Promise<{ id: string; name: string }[]>
  // `model` : un des moteurs des Réglages (sinon le moteur par défaut).
  edit(renderId: number, prompt: string, referenceImageIds: number[], marks?: AiMark[], model?: string): Promise<AiProposal[]>
  cancel(): Promise<void>
  keep(versionId: number): Promise<void>
  history(renderId: number): Promise<AiVersion[]>
  show(renderId: number, versionId: number | null): Promise<void>
}

export const AI_METHODS = ['status', 'setKey', 'saveSettings', 'listModels', 'edit', 'cancel', 'keep', 'history', 'show'] as const satisfies readonly (keyof AiApi)[]

// --- Édition ---

export interface CategoryOption {
  id: number
  name: string
  categories: { id: number; name: string }[]
}

export interface EditableImage {
  id: number
  url: string
}

// Image montrée par l'outil de rognage : l'image d'origine entière, et le cadre déjà choisi (null : aucun).
export interface CropSource {
  id: number
  url: string
  crop: CropRect | null
}

export interface ArticleInput {
  id: number | null
  name: string
  priceCents: number | null
  priceKind: PriceKind
  supplier: string
  url: string
  categoryId: number | null
  dimensions: string
  colorMaterial: string
  description: string
  tags: string[]
  privateNote: string
  images: EditableImage[]
}

export interface EditorChoices {
  categories: CategoryOption[]
  suppliers: string[]
  tags: string[]
}

// Photo préparée par l'interface : fichier d'origine + miniature JPEG sur fond blanc.
export interface ImageUpload {
  bytes: Uint8Array
  ext: string
  width: number
  height: number
  thumbnail: Uint8Array
}

export interface DownloadedImage {
  bytes: Uint8Array
  mimeType: string
}

// Fiche préremplie d'après la page du produit (champs vides : rien trouvé).
export interface ProductPrefill {
  name: string | null
  priceCents: number | null
  supplier: string | null
  description: string | null
  imageUrls: string[]
}

export interface UndoResult {
  label: string
  articleId: number
}

export type MenuCommand = 'undo' | 'save' | 'new-article' | 'new-project' | 'settings' | 'import' | 'check-update' | 'whats-new'

// Nouvelle version publiée sur GitHub.
export interface UpdateInfo {
  version: string
  notes: string
  sizeBytes: number
}

// Questions du processus principal à l'interface, avant de fermer l'appli.
// save : terminer la saisie en cours (resume : noter l'écran ouvert pour s'y rouvrir après une mise à jour,
// note : dire au retour que Mdeko a été mise à jour pendant son absence) ; can-restart : rien en cours ?
export type AppRequest = { kind: 'save'; resume: boolean; note: boolean } | { kind: 'can-restart' }

// Bilan d'un import de PDF (design book ou shopping list).
export interface ImportSummary {
  projectId: number | null
  projectTitle: string | null
  added: number
  reused: number
  renders: number
  needs: number
}

// Vérification de la base (écran « Vérification »).
export interface CheckGroup {
  id: string
  severity: 'error' | 'warning' | 'info'
  title: string
  description: string
  count: number
  articles: ArticleCard[] // les premiers seulement
  inProjectIds: number[] // parmi eux, ceux qui sont dans un projet (shopping list ou repère d'un plan)
  links: Record<number, string> // lien de la page produit des articles affichés
}

export interface CheckReport {
  checkedAt: string
  database: { path: string; sizeBytes: number; ok: boolean; problems: string[] }
  articles: number
  images: number
  links: { toCheck: number; ok: number }
  groups: CheckGroup[]
}

export interface LinkCheckProgress {
  done: number
  total: number
  gone: number
}

export interface MdekoApi {
  projects: ProjectsApi
  ai: AiApi
  homebyme: HomeByMeApi
  assistant: AssistantApi
  calendar: CalendarApi
  // Calendrier modifié (par l'assistant, un abonnement…) ; clic sur un rappel : jour à montrer.
  onCalendarChanged(listener: () => void): () => void
  onCalendarOpen(listener: (day: string) => void): () => void
  getAppInfo(): Promise<AppInfo>
  openDataFolder(): Promise<void>
  backupNow(): Promise<string>
  onBackupDone(listener: (at: string) => void): () => void
  searchArticles(query: ArticleQuery): Promise<ArticlePage>
  articleFacets(text: string, filters: ArticleFilters): Promise<ArticleFacets>
  getArticle(id: number): Promise<ArticleDetail | null>
  openExternal(url: string): Promise<void>
  editorChoices(): Promise<EditorChoices>
  getArticleInput(id: number): Promise<ArticleInput | null>
  saveArticle(input: ArticleInput): Promise<number>
  uploadImage(image: ImageUpload): Promise<EditableImage>
  downloadImage(url: string): Promise<DownloadedImage>
  readProductPage(url: string): Promise<ProductPrefill | null>
  cropSource(imageId: number): Promise<CropSource>
  readImage(imageId: number): Promise<{ bytes: Uint8Array; mimeType: string }>
  // Image rognée enregistrée (upload : la zone découpée) ; le cadre entier redonne l'image d'origine.
  saveCrop(sourceId: number, rect: CropRect, upload: ImageUpload | null): Promise<EditableImage>
  trashArticle(id: number): Promise<void>
  trashArticles(ids: number[]): Promise<void> // une seule annulation (⌘Z) pour tous
  countInProjects(ids: number[]): Promise<number>
  // Retire ces articles de tous les projets (un seul ⌘Z) ; renvoie le nombre de projets touchés.
  removeFromProjects(ids: number[]): Promise<number>
  // Lien ou prix vérifié à la main : l'article sort de l'anomalie (un seul ⌘Z).
  markVerified(ids: number[], what: 'link' | 'price'): Promise<void>
  restoreArticle(id: number): Promise<void>
  listTrash(): Promise<ArticleCard[]>
  emptyTrash(): Promise<{ deleted: number; keptInProjects: number }>
  undo(): Promise<UndoResult | null>
  confirm(message: string, detail: string, action: string): Promise<boolean>
  // Menu du Mac sous le pointeur (clic droit) ; renvoie l'`id` de l'élément choisi, null si fermé sans choix.
  popupMenu(items: MenuChoice[]): Promise<string | null>
  onMenu(listener: (command: MenuCommand) => void): () => void
  importPdf(path?: string): Promise<ImportSummary | null>
  onImportProgress(listener: (page: number, total: number) => void): () => void
  pathForFile(file: File): string
  checkDatabase(): Promise<CheckReport>
  // Tous les articles d'une anomalie (pas seulement ceux affichés) ; pour les doublons, tous sauf un par produit.
  checkGroupIds(groupId: string): Promise<number[]>
  checkLinks(): Promise<LinkCheckProgress>
  stopLinkCheck(): Promise<void>
  onLinkProgress(listener: (progress: LinkCheckProgress) => void): () => void
  onPriceProgress(listener: (progress: PriceCheckProgress) => void): () => void
  showDatabase(): Promise<void>
  checkUpdate(): Promise<UpdateInfo | null>
  installUpdate(): Promise<void>
  // Nouvelle version déjà trouvée (sans aller sur internet), pour une fenêtre qui s'ouvre.
  pendingUpdate(): Promise<UpdateInfo | null>
  onAppRequest(handler: (request: AppRequest) => unknown): () => void
  onUpdateAvailable(listener: (update: UpdateInfo) => void): () => void
  onUpdateProgress(listener: (done: number, total: number) => void): () => void
}

// Élément d'un menu du Mac ouvert par l'interface : un choix (id), un sous-menu, ou un séparateur.
export interface MenuChoice {
  label?: string
  id?: string
  enabled?: boolean
  submenu?: MenuChoice[]
  separator?: boolean
}

export const IPC = {
  getAppInfo: 'app:get-info',
  openDataFolder: 'app:open-data-folder',
  backupNow: 'app:backup-now',
  backupDone: 'app:backup-done',
  searchArticles: 'articles:search',
  articleFacets: 'articles:facets',
  getArticle: 'articles:get',
  openExternal: 'app:open-external',
  editorChoices: 'articles:editor-choices',
  getArticleInput: 'articles:get-input',
  saveArticle: 'articles:save',
  uploadImage: 'images:upload',
  downloadImage: 'images:download',
  readProductPage: 'articles:read-product-page',
  cropSource: 'images:crop-source',
  readImage: 'images:read',
  saveCrop: 'images:save-crop',
  trashArticle: 'articles:trash',
  trashArticles: 'articles:trash-many',
  countInProjects: 'articles:count-in-projects',
  removeFromProjects: 'articles:remove-from-projects',
  markVerified: 'articles:mark-verified',
  restoreArticle: 'articles:restore',
  listTrash: 'articles:list-trash',
  emptyTrash: 'articles:empty-trash',
  undo: 'app:undo',
  confirm: 'app:confirm',
  popupMenu: 'app:popup-menu',
  menu: 'menu:command',
  importPdf: 'import:pdf',
  importProgress: 'import:progress',
  checkDatabase: 'check:database',
  checkGroupIds: 'check:group-ids',
  checkLinks: 'check:links',
  stopLinkCheck: 'check:stop-links',
  linkProgress: 'check:link-progress',
  priceProgress: 'check:price-progress',
  showDatabase: 'app:show-database',
  checkUpdate: 'update:check',
  installUpdate: 'update:install',
  updateAvailable: 'update:available',
  updateProgress: 'update:progress',
  pendingUpdate: 'update:pending',
  appRequest: 'app:request',
  appReply: 'app:reply',
  // Projets : un canal unique, la méthode appelée est passée en premier argument.
  projects: 'projects:call',
  ai: 'ai:call',
  homebyme: 'homebyme:call',
  assistant: 'assistant:call',
  calendar: 'calendar:call',
  calendarChanged: 'calendar:changed',
  calendarOpen: 'calendar:open'
} as const

export const PROJECT_METHODS = [
  'list', 'create', 'get', 'update', 'duplicate', 'trash', 'restore', 'setRooms', 'addRenders', 'updateRender', 'removeRender',
  'reorder', 'addNeed', 'setNeedRoom', 'setNeedChoice', 'setNeedAlternatives', 'setNeedImages', 'removeNeed', 'duplicateNeed', 'setNeedQuantity', 'setTrendImages', 'listInspirationImages', 'listPaints', 'createPaint',
  'updatePaint', 'deletePaint', 'countPaintProjects', 'updatePaintBrand', 'replaceRenderImage', 'cropRender', 'addMarker', 'moveMarker', 'removeMarker',
  'listArtisans', 'saveArtisan', 'setLinks', 'getSettings', 'saveSettings', 'pages', 'editText', 'addNote', 'moveNote', 'copyNote', 'addObject', 'styleNote', 'restoreNote', 'restoreAdjustment',
  'deleteNote', 'adjust', 'resetPage', 'setPageHidden', 'export', 'prepareMail', 'openFolder'
] as const satisfies readonly (keyof ProjectsApi)[]
