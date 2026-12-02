import Link from 'next/link';
import type { RegionalComparisonLink } from '@/lib/regions/regional-links';

export default function RegionalComparisonLinks({ links, heading, description }: {
  links: RegionalComparisonLink[];
  heading: string;
  description: string;
}) {
  if (!links.length) return null;
  return (
    <section className="mb-8 rounded-2xl border border-blue-100 bg-white p-6">
      <h2 className="text-lg font-bold text-gray-900">{heading}</h2>
      <p className="mt-2 text-sm leading-relaxed text-gray-600">{description}</p>
      <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-3 text-sm">
        {links.map(link => <li key={link.href}>
          <Link href={link.href} prefetch={false} className="font-semibold text-blue-700 underline underline-offset-4">{link.label}</Link>
        </li>)}
      </ul>
    </section>
  );
}
