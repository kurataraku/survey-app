'use client';

import { useEffect, useState } from 'react';
import { apiPath } from '@/lib/base-path';

export default function CampusCityInput({ schoolId, prefecture, value, onChange, onBlur }: {
  schoolId?: string;
  prefecture?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const [options, setOptions] = useState<{ schoolId: string; prefecture: string; cities: string[] } | null>(null);
  useEffect(() => {
    if (!schoolId || !prefecture) return;
    const controller = new AbortController();
    fetch(apiPath(`/api/schools/id/${encodeURIComponent(schoolId)}/campus-cities?prefecture=${encodeURIComponent(prefecture)}`), { signal: controller.signal })
      .then(async response => response.ok ? response.json() : { cities: [] })
      .then(data => setOptions({ schoolId, prefecture, cities: Array.isArray(data.cities) ? data.cities.filter((city: unknown): city is string => typeof city === 'string') : [] }))
      .catch(() => { /* 候補を取得できなくても自由入力で回答できる */ });
    return () => controller.abort();
  }, [schoolId, prefecture]);
  const cities = options?.schoolId === schoolId && options?.prefecture === prefecture ? options?.cities ?? [] : [];
  return (
    <div>
      <input id="campus_city" name="campus_city" type="text" maxLength={40} value={value}
        onChange={event => onChange(event.target.value)} onBlur={onBlur} autoComplete="off"
        aria-describedby="campus-city-help" placeholder="例：横浜市、町田市、大阪市北区"
        className="w-full rounded-md border border-gray-300 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
      <p id="campus-city-help" className="mt-2 text-sm text-gray-600">
        学校の本校所在地ではなく、あなたが主に通っていたキャンパスの市区町村をご記入ください。オンライン中心などで分からない場合は空欄で構いません。番地は不要です。
      </p>
      {cities.length > 0 && <div className="mt-3 flex flex-wrap gap-2" aria-label="登録されているキャンパス所在地の候補">
        {cities.map(city => <button key={city} type="button" onClick={() => onChange(city)} aria-pressed={value === city}
          className="rounded-full border border-blue-200 px-3 py-2 text-sm text-blue-800 hover:bg-blue-50">{city}</button>)}
      </div>}
      {cities.length > 0 && <p className="mt-2 text-xs text-gray-500">実際に通っていた場所を選んでください。一覧にない場合は直接入力できます。</p>}
    </div>
  );
}
