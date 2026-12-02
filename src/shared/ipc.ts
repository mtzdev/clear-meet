import type { AiProvider, AiStatus, KeyTestResult } from './ai'
import type { ChatEvent, ChatSent, ChatState } from './chat'
import type { CleanupPreview, CleanupRequest, CleanupResult } from './cleanup'
import type { CompactionChangedEvent } from './compaction'
import type { ContentArea } from './content-area'
import type { FfmpegInstallState, FfmpegStatus } from './ffmpeg'
import type { FloatingInfo, NoteSavedEvent } from './floating'
import type {
  GroupChatEvent,
  GroupChatSent,
  GroupChatState,
  GroupScope,
  ScopeCandidate
} from './group-chat'
import type { GroupInput, GroupsOverview, GroupWithApplied } from './groups'
import type { LibraryQuery, LibraryResult, MeetingDetail } from './library'
import type { MeetingNote } from './meeting'
import type {
  AudioLevels,
  CaptureSourceInfo,
  CaptureSourceRef,
  ListSourcesRequest,
  FinishedRecording,
  PreflightInfo,
  RecordingState,
  RecoveryReport,
  RenamedMeeting,
  Result,
  StartRecordingRequest
} from './recording'
import type {
  MeetingsDirChoice,
  RelocationProgress,
  RelocationRequest,
  RelocationSummary
} from './relocation'
import type { SettingsPatch, SettingsView } from './settings'
import type { SummaryChangedEvent, SummaryFile } from './summary'
import type { TagInfo } from './tags'
import type { TranscriptChangedEvent, TranscriptFile } from './transcript'
import type { UpdateState } from './update'

/**
 * Contrato único de IPC (renderer -> main). Cada canal declara o tipo do
 * pedido e da resposta; main, preload e renderer derivam tudo daqui.
 * Para adicionar um canal: declare-o em `IpcContract`, em `IPC_CHANNELS`
 * (o compilador cobra) e implemente o handler em `src/main/ipc/handlers.ts`.
 */
export interface IpcContract {
  'app:getVersion': { request: void; response: string }
  'ffmpeg:status': { request: void; response: FfmpegStatus }
  /** Baixa e instala o FFmpeg se ele não estiver utilizável; devolve o estado na hora e o andamento vem por evento. */
  'ffmpeg:install': { request: void; response: FfmpegInstallState }
  /** Telas e janelas disponíveis, com miniaturas. */
  'capture:listSources': { request: ListSourcesRequest; response: CaptureSourceInfo[] }
  /** Pasta das Reuniões, espaço livre e FFmpeg, para avisar antes de gravar. */
  'recording:preflight': { request: void; response: PreflightInfo }
  'recording:getState': { request: void; response: RecordingState }
  'recording:start': { request: StartRecordingRequest; response: Result<null> }
  'recording:pause': { request: void; response: Result<null> }
  'recording:resume': { request: void; response: Result<null> }
  /** Troca a tela ou janela gravada sem parar; o áudio segue intacto e o Vídeo continua no mesmo arquivo. */
  'recording:switchSource': { request: CaptureSourceRef; response: Result<null> }
  /** Encerra a gravação e devolve a Reunião já finalizada (também fica em `RecordingState.finished`). */
  'recording:stop': { request: void; response: Result<FinishedRecording> }
  /** A UI já mostrou o resultado da última gravação: limpa `finished` do estado. */
  'recording:acknowledge': { request: void; response: null }
  /** Renomeia a Reunião no `meeting.json` e, se possível, a pasta. */
  'meeting:rename': { request: { folder: string; name: string }; response: Result<RenamedMeeting> }
  'meeting:reveal': { request: { folder: string }; response: null }
  /** Envia a Reunião inteira (a pasta) para a Lixeira; o índice e a miniatura saem junto. */
  'meeting:delete': { request: { folder: string }; response: Result<null> }
  /** Manda só o Vídeo para a Lixeira; a Reunião continua navegável pelo Áudio da reunião. */
  'meeting:deleteVideo': { request: { folder: string }; response: Result<{ freedBytes: number }> }
  /**
   * Área útil do Vídeo (sem as faixas pretas gravadas), medida em segundo plano e guardada em
   * cache; `null` se não há faixas, a medida não é confiável ou ainda não pode ser feita.
   */
  'video:contentArea': { request: { folder: string }; response: ContentArea | null }
  /** Tenta de novo a Compactação de uma Reunião cuja última tentativa falhou. */
  'compaction:retry': { request: { folder: string }; response: Result<null> }
  /** Quantas Reuniões e quanto espaço a Limpeza liberaria com este filtro (calculado nos arquivos). */
  'cleanup:preview': { request: CleanupRequest; response: Result<CleanupPreview> }
  /** Executa a Limpeza: envia para a Lixeira o que a prévia mostrou. */
  'cleanup:run': { request: CleanupRequest; response: Result<CleanupResult> }
  /** Anotações de uma Reunião pelo `id`, ordenadas por Instante (prévia na lista). */
  'library:notes': { request: { id: string }; response: Result<MeetingNote[]> }
  /** Lista e busca de Reuniões no índice (nome, conteúdo, datas, ordenação). */
  'library:search': { request: LibraryQuery; response: LibraryResult }
  /** Reconcilia o índice com as pastas (abrir a tela Reuniões); ignorado se acabou de rodar. */
  'library:refresh': { request: void; response: null }
  /** Abre uma Reunião pelo `id` (o `meeting.json` é a verdade; a pasta pode ter sido renomeada). */
  'meeting:get': { request: { id: string }; response: Result<MeetingDetail> }
  /** Anotações depois da gravação (só Reuniões prontas). `offsetMs` é o Instante. */
  'meeting:addNote': {
    request: { folder: string; offsetMs: number; text: string }
    response: Result<MeetingNote>
  }
  'meeting:updateNote': {
    request: { folder: string; noteId: string; text: string }
    response: Result<MeetingNote>
  }
  'meeting:deleteNote': { request: { folder: string; noteId: string }; response: Result<null> }
  /** Marca a Reunião (pronta) com a Tag, criando-a se for nova; devolve as Tags da Reunião. */
  'meeting:addTag': { request: { folder: string; name: string }; response: Result<string[]> }
  /** Tira a Tag da Reunião; a Tag continua no catálogo. */
  'meeting:removeTag': { request: { folder: string; name: string }; response: Result<string[]> }
  /** Grupos com contagem, duração e última Reunião, as sugestões e se dá para alterar. `recheck` testa de novo se a pasta aceita gravar. */
  'groups:list': { request: { recheck: boolean }; response: GroupsOverview }
  /** Cria o grupo; com `applyNow`, põe nele as Reuniões sem grupo que as regras pegam. */
  'groups:create': {
    request: GroupInput & { applyNow: boolean }
    response: Result<GroupWithApplied>
  }
  'groups:update': {
    request: GroupInput & { id: string; applyNow: boolean }
    response: Result<GroupWithApplied>
  }
  /** Apaga o grupo; as Reuniões ficam sem grupo. */
  'groups:delete': { request: { id: string }; response: Result<{ updated: number }> }
  /** Nova ordem dos grupos (a ordem é a prioridade das regras). */
  'groups:reorder': { request: { ids: string[] }; response: Result<null> }
  /** Quantas Reuniões sem grupo entrariam num grupo com estas regras (`id` = grupo em edição). */
  'groups:preview': {
    request: { id: string | null; rules: GroupInput['rules'] }
    response: { matching: number }
  }
  /** Põe as Reuniões (prontas) no grupo, ou com `groupId: null` tira do grupo. */
  'groups:setGroup': {
    request: { folders: string[]; groupId: string | null }
    response: Result<{ updated: number }>
  }
  /** Reunião nova: entra no primeiro grupo automático que combinar, se ainda não tem grupo. */
  'groups:autoAssign': {
    request: { folder: string }
    response: Result<{ groupId: string | null }>
  }
  'groups:acceptSuggestion': { request: { id: string }; response: Result<GroupWithApplied> }
  'groups:dismissSuggestion': { request: { id: string }; response: Result<null> }
  /** Catálogo efetivo de Tags (inclusive as sem Reunião), com a contagem de cada uma. */
  'tags:list': { request: void; response: TagInfo[] }
  /** Cria uma Tag no catálogo, sem marcar nenhuma Reunião. */
  'tags:create': { request: { name: string }; response: Result<TagInfo> }
  /** Renomeia a Tag em todas as Reuniões; para o nome de outra Tag que existe, junta as duas. */
  'tags:rename': {
    request: { from: string; to: string }
    response: Result<{ name: string; updated: number }>
  }
  /** Apaga a Tag do catálogo e de todas as Reuniões. */
  'tags:delete': { request: { name: string }; response: Result<{ updated: number }> }
  /** Transcrição pronta (`transcript.json`), ou `null` se a Reunião ainda não tem. */
  'transcript:get': { request: { folder: string }; response: Result<TranscriptFile | null> }
  /** Começa a Transcrição em segundo plano (ou retoma uma que falhou); o andamento vem por evento. */
  'transcript:start': {
    request: { folder: string; requestSummary: boolean; model?: string }
    response: Result<null>
  }
  'transcript:cancel': { request: { folder: string }; response: null }
  /** Renomeia um Falante em `transcript.json` (vale para a Transcrição inteira). */
  'transcript:renameSpeaker': {
    request: { folder: string; speakerId: string; name: string }
    response: Result<TranscriptFile>
  }
  /** Resumo pronto (`summary.json`), ou `null` se a Reunião ainda não tem. */
  'summary:get': { request: { folder: string }; response: Result<SummaryFile | null> }
  /** Gera o Resumo em segundo plano (ou refaz o que existe); o andamento vem por evento. */
  'summary:start': { request: { folder: string }; response: Result<null> }
  'summary:cancel': { request: { folder: string }; response: null }
  /** Conversa da Reunião: mensagens salvas e a resposta em geração, se houver. */
  'chat:get': { request: { folder: string }; response: Result<ChatState> }
  /** Faz uma pergunta; `text: null` repete a última pergunta que ficou sem resposta. */
  'chat:send': { request: { folder: string; text: string | null }; response: Result<ChatSent> }
  /** Para a resposta em geração (o que já chegou fica salvo). */
  'chat:stop': { request: { folder: string }; response: null }
  'chat:clear': { request: { folder: string }; response: Result<null> }
  /** Conversa de um grupo: mensagens, a resposta em geração e o escopo escolhido. */
  'groupChat:get': { request: { groupId: string }; response: Result<GroupChatState> }
  /** Reuniões do grupo que o escopo pode pegar, com a situação da Transcrição. */
  'groupChat:meetings': { request: { groupId: string }; response: Result<ScopeCandidate[]> }
  'groupChat:setScope': {
    request: { groupId: string; scope: GroupScope }
    response: Result<GroupScope>
  }
  /** Pergunta ao grupo; `text: null` repete a última pergunta que ficou sem resposta. */
  'groupChat:send': {
    request: { groupId: string; text: string | null }
    response: Result<GroupChatSent>
  }
  'groupChat:stop': { request: { groupId: string }; response: null }
  'groupChat:clear': { request: { groupId: string }; response: Result<null> }
  /** Chaves de IA: o renderer só vê "configurada" e os últimos 4 caracteres. */
  'ai:getStatus': { request: void; response: AiStatus }
  'ai:setKey': { request: { provider: AiProvider; key: string }; response: Result<AiStatus> }
  'ai:clearKey': { request: { provider: AiProvider }; response: AiStatus }
  /** Valida uma chave com uma chamada barata; sem `key`, testa a salva. */
  'ai:testKey': { request: { provider: AiProvider; key: string | null }; response: KeyTestResult }
  /** Abre no navegador um dos endereços permitidos (links para obter as chaves). */
  'app:openExternal': { request: { url: string }; response: null }
  'settings:get': { request: void; response: SettingsView }
  'settings:update': { request: SettingsPatch; response: SettingsView }
  /** Troca o atalho das Anotações depois de conferir que ele não está em uso por outro programa. */
  'settings:setNoteShortcut': { request: { accelerator: string }; response: Result<SettingsView> }
  /** Abre o seletor de pasta e mede as Reuniões que seriam movidas; `null` se o usuário cancelou. */
  'meetingsDir:choose': { request: void; response: Result<MeetingsDirChoice | null> }
  /** Troca a pasta das Reuniões (movendo as existentes, se pedido); o andamento vem por evento. */
  'meetingsDir:apply': { request: RelocationRequest; response: Result<RelocationSummary> }
  /** Interrompe a troca depois da Reunião em andamento. */
  'meetingsDir:cancel': { request: void; response: null }
  /** Abre no Explorador a pasta atual das Reuniões ou a que ficou para trás na última troca. */
  'meetingsDir:open': { request: { which: 'current' | 'previous' }; response: null }
  'recovery:getReport': { request: void; response: RecoveryReport }
  'recovery:retry': { request: void; response: RecoveryReport }
  /** Barra flutuante: atalho das Anotações e se ele foi registrado. */
  'floating:getInfo': { request: void; response: FloatingInfo }
  /** A barra pede a altura que o conteúdo precisa (cresce com a linha de avisos). */
  'floating:resize': { request: { height: number }; response: null }
  /** Traz de volta a janela principal (que fica oculta durante a gravação). */
  'floating:showMain': { request: void; response: null }
  /** Abre o campo de Anotação (botão da barra; o atalho global faz o mesmo). */
  'notes:openEditor': { request: void; response: null }
  /** Botão da barra: abre a lista de telas e janelas para trocar a Fonte (de novo, fecha). */
  'floating:toggleSourcePicker': { request: void; response: null }
  /** Fecha a lista de Fontes; `restoreFocus` devolve o foco ao app que o tinha ao abrir. */
  'floating:closeSourcePicker': { request: { restoreFocus: boolean }; response: null }
  /** O usuário começou a digitar: fixa o Instante da Anotação (primeira tecla menos o recuo). */
  'notes:begin': { request: void; response: null }
  /** Salva a Anotação no `meeting.json` e fecha o campo; texto vazio não salva. */
  'notes:save': { request: { text: string }; response: Result<null> }
  /** Fecha o campo sem salvar e devolve o foco ao app anterior. */
  'notes:cancel': { request: void; response: null }
  /** Estado da atualização automática (só no app instalado). */
  'update:getState': { request: void; response: UpdateState }
  /** Reinicia para instalar a atualização baixada; recusado durante a gravação. */
  'update:restart': { request: void; response: Result<null> }
}

/** Eventos main -> renderer (a UI se inscreve com `window.api.on`). */
export interface IpcEventContract {
  'recording:state': RecordingState
  'recording:level': AudioLevels
  'recovery:report': RecoveryReport
  'floating:info': FloatingInfo
  /** Uma Anotação foi salva (a barra mostra um aviso breve). */
  'notes:saved': NoteSavedEvent
  /** O campo de Anotação foi aberto: a UI limpa o texto e foca. */
  'notes:opened': null
  /** O estado ou o progresso da Transcrição de uma Reunião mudou. */
  'transcript:changed': TranscriptChangedEvent
  /** O estado do Resumo de uma Reunião mudou. */
  'summary:changed': SummaryChangedEvent
  /** Resposta da Conversa chegando, concluída ou com erro. */
  'chat:event': ChatEvent
  /** Resposta da Conversa de um grupo chegando, concluída ou com erro. */
  'groupChat:event': GroupChatEvent
  /** A Compactação de uma Reunião mudou de estado ou avançou. */
  'compaction:changed': CompactionChangedEvent
  /** O índice da Biblioteca mudou: telas com lista de Reuniões consultam de novo. */
  'library:changed': null
  /** A atualização automática mudou de estado (baixando, pronta…). */
  'update:changed': UpdateState
  /** Andamento da instalação do FFmpeg. */
  'ffmpeg:install': FfmpegInstallState
  /** Andamento da troca da pasta das Reuniões. */
  'meetingsDir:progress': RelocationProgress
}

export type IpcEventName = keyof IpcEventContract
export type IpcEventPayload<E extends IpcEventName> = IpcEventContract[E]

export type IpcChannel = keyof IpcContract
export type IpcRequest<C extends IpcChannel> = IpcContract[C]['request']
export type IpcResponse<C extends IpcChannel> = IpcContract[C]['response']

/** Argumentos de `invoke`: canais com pedido `void` não recebem argumento. */
export type IpcInvokeArgs<C extends IpcChannel> = [IpcRequest<C>] extends [void]
  ? []
  : [request: IpcRequest<C>]

/** Canais cujo pedido é `void` (consultas sem parâmetros). */
export type VoidChannel = {
  [C in IpcChannel]: [IpcRequest<C>] extends [void] ? C : never
}[IpcChannel]

/** Implementação de um canal no main. */
export type IpcHandler<C extends IpcChannel> = (
  request: IpcRequest<C>
) => IpcResponse<C> | Promise<IpcResponse<C>>

/** Um handler por canal do contrato (o compilador exige todos). */
export type IpcHandlers = { [C in IpcChannel]: IpcHandler<C> }

/** Lista de canais em runtime (o preload só encaminha canais conhecidos). */
export const IPC_CHANNELS = {
  'app:getVersion': true,
  'ffmpeg:status': true,
  'ffmpeg:install': true,
  'capture:listSources': true,
  'recording:preflight': true,
  'recording:getState': true,
  'recording:start': true,
  'recording:pause': true,
  'recording:resume': true,
  'recording:switchSource': true,
  'recording:stop': true,
  'recording:acknowledge': true,
  'meeting:rename': true,
  'meeting:reveal': true,
  'meeting:delete': true,
  'meeting:deleteVideo': true,
  'compaction:retry': true,
  'video:contentArea': true,
  'cleanup:preview': true,
  'cleanup:run': true,
  'library:notes': true,
  'library:search': true,
  'library:refresh': true,
  'meeting:get': true,
  'meeting:addNote': true,
  'meeting:updateNote': true,
  'meeting:deleteNote': true,
  'meeting:addTag': true,
  'meeting:removeTag': true,
  'tags:list': true,
  'tags:create': true,
  'tags:rename': true,
  'tags:delete': true,
  'groups:list': true,
  'groups:create': true,
  'groups:update': true,
  'groups:delete': true,
  'groups:reorder': true,
  'groups:preview': true,
  'groups:setGroup': true,
  'groups:autoAssign': true,
  'groups:acceptSuggestion': true,
  'groups:dismissSuggestion': true,
  'transcript:get': true,
  'transcript:start': true,
  'transcript:cancel': true,
  'transcript:renameSpeaker': true,
  'summary:get': true,
  'summary:start': true,
  'summary:cancel': true,
  'chat:get': true,
  'chat:send': true,
  'chat:stop': true,
  'chat:clear': true,
  'groupChat:get': true,
  'groupChat:meetings': true,
  'groupChat:setScope': true,
  'groupChat:send': true,
  'groupChat:stop': true,
  'groupChat:clear': true,
  'ai:getStatus': true,
  'ai:setKey': true,
  'ai:clearKey': true,
  'ai:testKey': true,
  'app:openExternal': true,
  'settings:get': true,
  'settings:update': true,
  'settings:setNoteShortcut': true,
  'meetingsDir:choose': true,
  'meetingsDir:apply': true,
  'meetingsDir:cancel': true,
  'meetingsDir:open': true,
  'recovery:getReport': true,
  'recovery:retry': true,
  'floating:getInfo': true,
  'floating:resize': true,
  'floating:showMain': true,
  'notes:openEditor': true,
  'floating:toggleSourcePicker': true,
  'floating:closeSourcePicker': true,
  'notes:begin': true,
  'notes:save': true,
  'notes:cancel': true,
  'update:getState': true,
  'update:restart': true
} as const satisfies Record<IpcChannel, true>

export const IPC_EVENTS = {
  'recording:state': true,
  'recording:level': true,
  'recovery:report': true,
  'floating:info': true,
  'notes:saved': true,
  'notes:opened': true,
  'transcript:changed': true,
  'summary:changed': true,
  'chat:event': true,
  'groupChat:event': true,
  'compaction:changed': true,
  'library:changed': true,
  'update:changed': true,
  'ffmpeg:install': true,
  'meetingsDir:progress': true
} as const satisfies Record<IpcEventName, true>

export function isIpcEvent(value: unknown): value is IpcEventName {
  return typeof value === 'string' && Object.hasOwn(IPC_EVENTS, value)
}

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && Object.hasOwn(IPC_CHANNELS, value)
}

/** API exposta ao renderer em `window.api`. */
export interface RendererApi {
  invoke<C extends IpcChannel>(channel: C, ...args: IpcInvokeArgs<C>): Promise<IpcResponse<C>>
  /** Inscreve-se num evento do main; devolve a função que cancela a inscrição. */
  on<E extends IpcEventName>(event: E, listener: (payload: IpcEventPayload<E>) => void): () => void
}
