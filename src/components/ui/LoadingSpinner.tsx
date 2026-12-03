export function LoadingSpinner({ label = 'Opening your pages…' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 gap-3 text-[#846E6B]">
      <div className="w-8 h-8 rounded-full border-2 border-[#C8B6D9] border-t-[#604B49] animate-spin" />
      <p className="text-sm font-serif-display italic text-lg text-[#604B49]/80">
        {label}
      </p>
    </div>
  );
}
