import sectionsData from '@/data/album-sections.json';
import type { PhotoEntry } from '@/data/types';

interface SectionConfig {
  id: string;
  title: string;
  description?: string;
  reflection?: string;
  photoIds: string[];
}

export type AlbumSection = Omit<SectionConfig, 'photoIds'> & { photos: PhotoEntry[] };

const albums = new Map<string, SectionConfig[]>(Object.entries(sectionsData));

export function getAlbumSections(slug: string, photos: PhotoEntry[]): AlbumSection[] | undefined {
  const config = albums.get(slug);
  if (!config) return undefined;

  const remaining = new Map(photos.map((photo) => [photo.id, photo]));
  const sections = config.map(({ id, title, description, reflection, photoIds }) => ({
    id, title, description, reflection,
    photos: photoIds.flatMap((photoId) => {
      const photo = remaining.get(photoId);
      remaining.delete(photoId);
      return photo ? [photo] : [];
    }),
  })).filter((section) => section.photos.length);

  if (!remaining.size) return sections;
  return [...sections, { id: 'unassigned', title: '其他照片', photos: [...remaining.values()] }];
}
