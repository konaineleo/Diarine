import { Link } from 'react-router-dom';

interface BrandLogoProps {
  to?: string;
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

export function BrandLogo({ to = '/', size = 'md', showTagline = false }: BrandLogoProps) {
  const textClass =
    size === 'lg'
      ? 'text-3xl md:text-4xl'
      : size === 'sm'
        ? 'text-xl'
        : 'text-2xl';

  const content = (
    <span className="inline-flex items-center gap-2.5 group">
      <span
        aria-hidden="true"
        className="relative flex items-center justify-center w-8 h-8 rounded-xl bg-[#E8DCD2] border border-[#604B49]/15 shadow-xs group-hover:bg-[#DFD2C6] transition-colors"
      >
        <span className="flex items-center gap-0.5">
          <span className="w-0.5 h-2.5 rounded-full bg-[#C8B6D9]" />
          <span className="w-0.5 h-4 rounded-full bg-[#604B49]" />
          <span className="w-0.5 h-3 rounded-full bg-[#D9AFA8]" />
        </span>
      </span>
      <span className="flex flex-col">
        <span
          className={`font-serif-display font-semibold tracking-tight text-[#604B49] lowercase leading-none ${textClass}`}
        >
          diarine.
        </span>
        {showTagline && (
          <span className="text-[11px] text-[#846E6B] tracking-wide mt-0.5">
            Your voice. Your memories. Your little world.
          </span>
        )}
      </span>
    </span>
  );

  return (
    <Link to={to} className="inline-flex items-center focus:outline-none">
      {content}
    </Link>
  );
}
