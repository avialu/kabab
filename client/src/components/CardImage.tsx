import { useCardImage } from "../utils/cardImages";

/**
 * A whole card picture: never cropped, and shown only once it is complete.
 * The space around it is filled with a blurred copy of the same picture.
 */
export function CardImage({ src, alt }: { src: string; alt: string }) {
  const url = useCardImage(src);
  return (
    <div className={`card-picture ${url ? "ready" : "loading"}`}>
      {url ? (
        <>
          <img className="card-picture-fill" src={url} alt="" aria-hidden />
          <img className="card-picture-main" src={url} alt={alt} draggable={false} />
        </>
      ) : (
        <span className="card-picture-spinner" role="img" aria-label={alt} />
      )}
    </div>
  );
}

export function CardThumb({ src }: { src: string }) {
  const url = useCardImage(src);
  return url ? <img src={url} alt="" draggable={false} /> : null;
}
