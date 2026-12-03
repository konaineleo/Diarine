import type { ReactNode } from 'react';

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="paper-card rounded-3xl px-6 py-12 text-center flex flex-col items-center">
      <div className="w-14 h-14 rounded-2xl bg-[#E8DCD2]/80 flex items-center justify-center text-[#604B49] mb-4">
        {icon}
      </div>
      <h3 className="font-serif-display text-2xl font-semibold text-[#604B49]">
        {title}
      </h3>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-[#846E6B]">
        {description}
      </p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
