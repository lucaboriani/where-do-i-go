import type { Section } from "@/lib/pod/schema";

type Photo = Section["photos"][number];
type Kind = "wide" | "lone" | undefined;

/** A reserved-box `<img>`: real width/height set the aspect ratio so layout
 *  never shifts, and blurDataUrl paints until the real photo loads (spec §8). */
function Plate({ photo, kind }: { photo: Photo; kind?: Kind }) {
  const style: React.CSSProperties = {};
  if (photo.width && photo.height) style.aspectRatio = `${photo.width} / ${photo.height}`;
  if (photo.blurDataUrl) style.backgroundImage = `url("${photo.blurDataUrl}")`;
  return (
    <div className={kind ? `plate plate--${kind}` : "plate"} style={style}>
      {/* eslint-disable-next-line @next/next/no-img-element --
          PERMANENT: next/image cannot serve a Pod URL. Remove only if that
          changes. See components/studio/entry-editor/fields/photo-fields. */}
      <img src={photo.contentUrl} alt={photo.caption?.value ?? ""} loading="lazy" />
    </div>
  );
}

const landscape = (p: Photo) => !!p.width && !!p.height && p.width > p.height;

/** Landscape spans; two consecutive portraits pair; any other portrait sits
 *  alone in the left column. Input order is never changed. */
const layout = (photos: Photo[]): Kind[] => {
  const kinds: Kind[] = [];
  for (let i = 0; i < photos.length; i++) {
    if (landscape(photos[i])) kinds.push("wide");
    else if (i + 1 < photos.length && !landscape(photos[i + 1])) {
      kinds.push(undefined, undefined);
      i++;
    } else kinds.push("lone");
  }
  return kinds;
};

/** A server component: no hooks, no events, nothing to hydrate. One photo
 *  bleeds to the column edge; two or more share a `.pair` grid inside the
 *  text column (spec §8). */
export function EntrySection({ section }: { section: Section }) {
  const photos = section.photos;
  const caption = photos[0]?.caption;
  return (
    <>
      {section.text && (
        <div className="wrap">
          <div className="entry-prose prose">
            {section.text.value.split(/\n{2,}/).map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </div>
        </div>
      )}
      {photos.length === 1 && (
        <figure className="entry-figure entry-figure--bleed">
          <Plate photo={photos[0]} />
          {caption && <figcaption className="caption">{caption.value}</figcaption>}
        </figure>
      )}
      {photos.length >= 2 && (
        <div className="wrap">
          <figure className="entry-figure">
            <div className="pair">
              {layout(photos).map((kind, i) => (
                <Plate key={photos[i].contentUrl} photo={photos[i]} kind={kind} />
              ))}
            </div>
            {caption && <figcaption className="caption">{caption.value}</figcaption>}
          </figure>
        </div>
      )}
    </>
  );
}
