import { queryOptions } from '@tanstack/react-query'
import { FILE_TYPES, type FileKind, type FileList, type FileType, type Me } from '@vetora/contracts'
import { api } from './client'
import { patientParams } from './patients'

/** The files of a patient, those of their visits too (#87): the page asks again whenever it is opened. */
export const filesQuery = (me: Me, patientId: string) =>
  queryOptions({
    queryKey: ['files', me.practice.id, patientId] as const,
    queryFn: async (): Promise<FileList> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/patients/{patientId}/files', {
        params: patientParams(me, patientId),
      })
      if (!data) throw new Error(`files answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

const fileParams = (me: Me, patientId: string, fileId: string) => {
  const { header, path } = patientParams(me, patientId)
  return { header, path: { ...path, fileId } }
}

type Attached = { id: string; file: File; kind: FileKind; visitId?: string }

/** Attach a file, sent as a form. */
export const attachFile = (me: Me, patientId: string, { id, file, kind, visitId }: Attached) =>
  api.PUT('/api/p/{practiceId}/patients/{patientId}/files/{fileId}', {
    params: fileParams(me, patientId, id),
    // The generated type of a file's bytes is a string; the form below is what is sent.
    body: { file: '', kind, visitId },
    bodySerializer: () => {
      const form = new FormData()
      form.set('file', file)
      form.set('kind', kind)
      if (visitId) form.set('visitId', visitId)
      return form
    },
  })

export const removeFile = (me: Me, patientId: string, fileId: string) =>
  api.POST('/api/p/{practiceId}/patients/{patientId}/files/{fileId}/remove', {
    params: fileParams(me, patientId, fileId),
  })

/** Where a file is read from, for the next five minutes; undefined when it could not be asked for. */
export async function linkToFile(me: Me, patientId: string, fileId: string): Promise<string | undefined> {
  const { data } = await api
    .GET('/api/p/{practiceId}/patients/{patientId}/files/{fileId}/link', { params: fileParams(me, patientId, fileId) })
    .catch(() => ({ data: undefined }))
  return data?.url
}

/** Whether a file may be one to attach, by its name's ending; without one the browser cannot tell, and the API reads its bytes. */
export const looksAttachable = (file: File) =>
  file.type === '' || (FILE_TYPES as readonly string[]).includes(file.type as FileType)
