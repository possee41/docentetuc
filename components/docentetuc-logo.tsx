import Image from "next/image";

export function HorizontalBrandLogo({ className = "", alt = "DocenteTuc", variant = "adaptive" }: { className?: string; alt?: string; variant?: "adaptive" | "light" }) {
  if (variant === "light") {
    return <Image src="/brand/docentetuc-logo.webp" alt={alt} width={1200} height={274} unoptimized className={className} />;
  }
  return <>
    <Image src="/brand/docentetuc-logo.webp" alt={alt} width={1200} height={274} unoptimized className={`${className} dt-brand-logo-light`} />
    <Image src="/brand/docentetuc-logo-dark.webp" alt={alt} width={1200} height={274} unoptimized className={`${className} dt-brand-logo-dark`} />
  </>;
}
