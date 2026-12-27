import { queryOptions } from '@tanstack/react-query'
import type {
  DocumentList,
  DocumentPreview,
  DocumentQuery,
  DocumentRequest,
  IssuedDocument,
  Me,
} from '@vetora/contracts'
import type { Language } from '@vetora/i18n'
import { api } from './client'
import { practiceParams } from './practice'

/** What the clinic prints for a client (#96): what it would say, what was issued, and the PDF of one. */

/** What a document would say now; null when there is nothing to print any more. Read anew each time it is opened. */
export const documentPreviewQuery = (me: Me, document: DocumentRequest) =>
  queryOptions({
    queryKey: ['document', me.practice.id, document] as const,
    queryFn: async (): Promise<DocumentPreview | null> => {
      const { data, response } = await api.POST('/api/p/{practiceId}/documents/contents', {
        params: practiceParams(me),
        body: document,
      })
      if (data) return data
      if (response.status === 404 || response.status === 409) return null
      throw new Error(`the document answered ${response.status}`)
    },
    staleTime: 0,
    gcTime: 0,
  })

/** The lists of issued documents, whatever they are of. */
export const documentsKey = (me: Me) => ['documents', me.practice.id] as const

/** What was issued of a patient, a visit or an invoice. */
export const documentsQuery = (me: Me, of: DocumentQuery) =>
  queryOptions({
    queryKey: [...documentsKey(me), of] as const,
    queryFn: async (): Promise<DocumentList> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/documents', {
        params: { ...practiceParams(me), query: of },
      })
      if (!data) throw new Error(`the documents answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** Issue a document in a language: the one issued, or why none was. */
export async function issueDocument(
  me: Me,
  document: DocumentRequest,
  language: Language,
): Promise<IssuedDocument | 'changed' | 'failed'> {
  const answer = await api
    .POST('/api/p/{practiceId}/documents', { params: practiceParams(me), body: { document, language } })
    .catch(() => undefined)
  if (answer?.data) return answer.data
  return answer?.response.status === 404 || answer?.response.status === 409 ? 'changed' : 'failed'
}

/** Where a document's PDF is read from, for the next five minutes; undefined when it could not be asked for. */
export async function linkToDocument(me: Me, documentId: string): Promise<string | undefined> {
  const { header, path } = practiceParams(me)
  const { data } = await api
    .GET('/api/p/{practiceId}/documents/{documentId}/link', { params: { header, path: { ...path, documentId } } })
    .catch(() => ({ data: undefined }))
  return data?.url
}
