import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, HeartHandshake, ShieldCheck, Sparkles, Trophy } from 'lucide-react';
import bannerAntiHoax from '../assets/images/banner_anti_hoax_1796817727848.jpg';
import bannerDisiplinPrestasi from '../assets/images/banner_disiplin_prestasi_1796817804459.jpg';
import bannerPeduliSesama from '../assets/images/banner_peduli_sesama_1796817728225.jpg';
import bannerStopBullying from '../assets/images/banner_stop_bullying_1796817729760.jpg';

interface CampaignSlide {
  id: string;
  kicker: string;
  title: string;
  description: string;
  image: string;
  alt: string;
  borderClass: string;
  fallbackBg: string;
  scrimClass: string;
  kickerClass: string;
  indicatorActive: string;
  iconBg: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const CAMPAIGN_SLIDES: CampaignSlide[] = [
  {
    id: 'stop-bullying',
    kicker: 'Kampanye Sekolah Ramah · Anti Perundungan',
    title: 'Stop Bullying, Jaga Sekolah Tetap Aman & Nyaman',
    description:
      'Setiap siswa berhak belajar tanpa rasa takut. Saling menghargai, berhenti mengejek, dan berani melapor ke guru BK atau wali kelas bila melihat perundungan.',
    image: bannerStopBullying,
    alt: 'Ilustrasi siswa dan siswi SMA saling merangkul dan tersenyum ramah di halaman sekolah sebagai kampanye stop bullying',
    borderClass: 'border-rose-200/80',
    fallbackBg: 'bg-gradient-to-r from-sky-100 via-amber-50 to-rose-100',
    scrimClass: 'bg-gradient-to-r from-[#F2FAFF]/97 via-[#F7FBFF]/90 via-48% to-transparent',
    kickerClass: 'text-rose-700',
    indicatorActive: 'bg-rose-500',
    iconBg: 'bg-rose-100 text-rose-700',
    Icon: HeartHandshake,
  },
  {
    id: 'anti-hoax',
    kicker: 'Literasi Digital · Bijak Bermedia Sosial',
    title: 'Saring Sebelum Sharing, Lawan Berita Hoax!',
    description:
      'Cek kebenaran sumber berita sebelum meneruskan informasi di grup kelas maupun media sosial. Pelajar cerdas selalu mengutamakan fakta dan etika digital.',
    image: bannerAntiHoax,
    alt: 'Ilustrasi siswa SMA memeriksa kebenaran informasi dengan kaca pembesar dan perisai verifikasi di perpustakaan',
    borderClass: 'border-sky-200/80',
    fallbackBg: 'bg-gradient-to-r from-sky-100 via-indigo-50 to-teal-100',
    scrimClass: 'bg-gradient-to-r from-[#EEF8FF]/97 via-[#F2F9FF]/90 via-48% to-transparent',
    kickerClass: 'text-sky-700',
    indicatorActive: 'bg-sky-600',
    iconBg: 'bg-sky-100 text-sky-700',
    Icon: ShieldCheck,
  },
  {
    id: 'disiplin-prestasi',
    kicker: 'Budaya Positif · Ketertiban Sekolah',
    title: 'Disiplin Hadir Tepat Waktu, Raih Prestasi Terbaik',
    description:
      'Biasakan datang sebelum pukul 07:15 WIB dan lakukan tap kartu RFID di gerbang utama. Kebiasaan disiplin setiap pagi membangun masa depan gemilang.',
    image: bannerDisiplinPrestasi,
    alt: 'Ilustrasi siswa SMA berangkat pagi dengan semangat menuju gerbang sekolah bertuliskan jam tepat waktu dan piala prestasi',
    borderClass: 'border-emerald-200/80',
    fallbackBg: 'bg-gradient-to-r from-emerald-50 via-sky-50 to-amber-50',
    scrimClass: 'bg-gradient-to-r from-[#F0FDF7]/97 via-[#F4FCF9]/90 via-48% to-transparent',
    kickerClass: 'text-emerald-700',
    indicatorActive: 'bg-emerald-600',
    iconBg: 'bg-emerald-100 text-emerald-700',
    Icon: Trophy,
  },
  {
    id: 'peduli-sesama',
    kicker: 'Karakter Pelajar · Saling Peduli & Kolaboratif',
    title: 'Bangun Pertemanan Sehat, Tumbuh & Berprestasi Bersama',
    description:
      'Dukung teman belajar, jaga kesehatan mental, dan ciptakan suasana kelas yang positif agar setiap hari di SMAN 1 Lumbung terasa menyenangkan.',
    image: bannerPeduliSesama,
    alt: 'Ilustrasi siswa dan siswi SMA belajar kelompok bersama dengan ceria di taman sekolah yang hijau',
    borderClass: 'border-violet-200/80',
    fallbackBg: 'bg-gradient-to-r from-violet-50 via-emerald-50 to-amber-50',
    scrimClass: 'bg-gradient-to-r from-[#F5F8F2]/97 via-[#F7FAF5]/90 via-48% to-transparent',
    kickerClass: 'text-violet-700',
    indicatorActive: 'bg-violet-600',
    iconBg: 'bg-violet-100 text-violet-700',
    Icon: Sparkles,
  },
];

export function StudentCampaignSlider() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [loadedIndices, setLoadedIndices] = useState<Record<number, boolean>>({ 0: true });
  const [paused, setPaused] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setLoadedIndices((prev) => (prev[activeIndex] ? prev : { ...prev, [activeIndex]: true }));
  }, [activeIndex]);

  useEffect(() => {
    if (paused) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const interval = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % CAMPAIGN_SLIDES.length);
    }, 5000);

    return () => window.clearInterval(interval);
  }, [paused]);

  function handlePrev() {
    setActiveIndex((prev) => (prev - 1 + CAMPAIGN_SLIDES.length) % CAMPAIGN_SLIDES.length);
  }

  function handleNext() {
    setActiveIndex((prev) => (prev + 1) % CAMPAIGN_SLIDES.length);
  }

  const current = CAMPAIGN_SLIDES[activeIndex];
  const SlideIcon = current.Icon;

  return (
    <section
      aria-label="Banner Kampanye Sekolah"
      aria-roledescription="carousel"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`relative overflow-hidden rounded-3xl border ${current.borderClass} ${current.fallbackBg} shadow-xs min-h-[210px] sm:min-h-[232px] flex items-stretch transition-colors duration-300`}
    >
      {/* Background slides mount on demand and crossfade smoothly using opacity */}
      {CAMPAIGN_SLIDES.map((slide, idx) => {
        const isCurrent = idx === activeIndex;
        if (failedImages[slide.id] || (!isCurrent && !loadedIndices[idx])) return null;
        return (
          <img
            key={slide.id}
            src={slide.image}
            alt={slide.alt}
            loading={idx === 0 ? 'eager' : 'lazy'}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() =>
              setFailedImages((prev) => ({
                ...prev,
                [slide.id]: true,
              }))
            }
            className={`absolute inset-0 h-full w-full object-cover object-right select-none transition-opacity duration-500 ${
              isCurrent ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          />
        );
      })}

      {/* Measured light left-hand scrim for crisp text legibility */}
      <div className={`absolute inset-0 ${current.scrimClass}`} aria-hidden="true" />

      {/* Content + Navigation Controls */}
      <div className="relative z-10 w-full p-5 sm:p-7 flex flex-col justify-between gap-4">
        <div className="max-w-xl">
          <div className={`flex items-center gap-2 text-xs font-semibold ${current.kickerClass}`}>
            <span className={`inline-flex h-6 w-6 items-center justify-center rounded-lg ${current.iconBg}`}>
              <SlideIcon className="h-3.5 w-3.5" />
            </span>
            <span>{current.kicker}</span>
          </div>

          <h2 className="mt-2.5 text-lg sm:text-2xl font-bold tracking-tight text-slate-900 leading-snug text-balance">
            {current.title}
          </h2>

          <p className="mt-1.5 text-xs sm:text-[13.5px] text-slate-700 leading-relaxed max-w-lg">
            {current.description}
          </p>
        </div>

        {/* Bottom Slider Indicators & Prev/Next Controls */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2" role="tablist" aria-label="Pilih slide kampanye">
            {CAMPAIGN_SLIDES.map((slide, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={slide.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={`Slide ${idx + 1}: ${slide.title}`}
                  onClick={() => setActiveIndex(idx)}
                  className={`h-2 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 ${
                    selected
                      ? `w-7 ${current.indicatorActive}`
                      : 'w-2 bg-slate-400/50 hover:bg-slate-500/70'
                  }`}
                />
              );
            })}
            <span className="ml-1.5 text-[11px] font-semibold text-slate-500 tabular-nums">
              {activeIndex + 1} / {CAMPAIGN_SLIDES.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Banner sebelumnya"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/80 bg-white/85 backdrop-blur-xs text-slate-700 hover:bg-white shadow-2xs transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Banner berikutnya"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/80 bg-white/85 backdrop-blur-xs text-slate-700 hover:bg-white shadow-2xs transition-colors"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
