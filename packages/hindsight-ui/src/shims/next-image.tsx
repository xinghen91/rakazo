/** `next/image` is only used for local logos; a plain `<img>` renders them the same. */
import type { ImgHTMLAttributes } from "react";

type ImageProps = ImgHTMLAttributes<HTMLImageElement> & {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  priority?: boolean;
  unoptimized?: boolean;
};

export function Image({ src, alt, width, height, ...rest }: ImageProps) {
  return <img src={src} alt={alt} width={width} height={height} {...rest} />;
}

export default Image;
