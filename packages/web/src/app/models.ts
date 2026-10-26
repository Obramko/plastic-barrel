import { useLingui } from '@lingui/react/macro';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError, type BedView, type PrinterModel } from './api.ts';

export const MODELS_KEY = ['printer-models'] as const;
export const PROFILES_KEY = ['printer-profiles'] as const;

export function modelsQuery(api: Api) {
  return queryOptions({
    queryKey: MODELS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printer-models');
      if (data === undefined) throw new ApiError('GET /api/printer-models', response.status);
      return data;
    },
  });
}

export function profilesQuery(api: Api) {
  return queryOptions({
    queryKey: PROFILES_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printer-profiles');
      if (data === undefined) throw new ApiError('GET /api/printer-profiles', response.status);
      return data;
    },
  });
}

/** Where the server serves a picture; the browser never loads one from anywhere else (spec 3.2c). */
export function imageUrl(id: string): string {
  return `/api/images/${id}`;
}

/** Sends a picture file as the raw body of a PUT, as the picture routes take it. */
export function pictureBody(file: Blob) {
  return {
    body: file as never,
    bodySerializer: (body: unknown) => body as BodyInit,
    headers: { 'content-type': file.type },
  };
}

/** "220 × 215 mm", "Ø 180 mm" and "up to 250 mm high", in the app language. */
export function useBedText(): { size: (bed: BedView) => string; height: (bed: BedView) => string } {
  const { t, i18n } = useLingui();
  const mm = (value: number) => i18n.number(value, { maximumFractionDigits: 1 });
  return {
    size(bed) {
      const width = mm(bed.width);
      const depth = mm(bed.depth);
      if (bed.shape === 'circle') return t`Ø ${width} mm`;
      if (bed.shape === 'polygon') return t`${width} × ${depth} mm, shaped`;
      return t`${width} × ${depth} mm`;
    },
    height(bed) {
      const height = mm(bed.maxHeight);
      return t`up to ${height} mm high`;
    },
  };
}

/** "From OrcaSlicer v2.4.2 (AGPL-3.0)" for an imported model, with where to see its file. */
export function useAttribution(): (
  model: Pick<PrinterModel, 'source'>,
) => { text: string; url: string | null } | null {
  const { t } = useLingui();
  return (model) => {
    const ref = model.source?.ref;
    if (ref === undefined) return null;
    const name = ref.sourceName ?? model.source?.id ?? '';
    const release = ref.release ?? '';
    const license = ref.license;
    const text =
      license == null ? t`From ${name} ${release}` : t`From ${name} ${release} (${license})`;
    return { text, url: ref.url ?? null };
  };
}
