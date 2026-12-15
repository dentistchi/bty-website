function nativeDistributionUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_BTY_IOS_APP_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && ["apps.apple.com", "testflight.apple.com"].includes(url.hostname) ? url.href : null;
  } catch { return null; }
}
export default function InstallBty({ locale = "en" }: { locale?: string }) {
  const ko = locale === "ko"; const native = nativeDistributionUrl();
  return <main className="min-h-screen bg-[#0B1F3A] px-6 py-12 text-white"><div className="mx-auto flex max-w-xl flex-col gap-6">
    <h1 className="text-3xl font-semibold">{ko ? "iPhone에서 BTY 사용하기" : "BTY on your iPhone"}</h1>
    <section className="flex flex-col gap-3"><h2 className="text-xl">{ko ? "BTY iPhone 앱" : "BTY iPhone app"}</h2>
      {native ? <a className="min-h-11 rounded-lg bg-[#C9A66B] px-4 py-3 font-semibold text-[#0B1F3A]" href={native}>{ko ? "iPhone 앱 배포 페이지 열기" : "Open iPhone app distribution page"}</a> : <p>{ko ? "App Store 또는 TestFlight 다운로드 링크가 아직 등록되지 않았습니다. 이 페이지에서는 앱 다운로드를 제공하지 않습니다." : "An App Store or TestFlight download link hasn't been added yet. This page doesn't provide an app download."}</p>}
    </section>
    <section className="flex flex-col gap-3"><h2 className="text-xl">{ko ? "웹사이트를 홈 화면에 추가" : "Add the website to your Home Screen"}</h2><p>{ko ? "별도의 웹 앱 옵션입니다. iPhone 앱 다운로드와는 다릅니다." : "This is a separate web app option, different from downloading the iPhone app."}</p>
      <ol className="list-decimal space-y-3 pl-5"><li>{ko ? "Safari에서 arena.btydaily.com을 여세요." : "Open arena.btydaily.com in Safari."}</li><li>{ko ? "Safari의 공유 메뉴에서 ‘홈 화면에 추가’를 선택하고 추가하세요." : "From Safari's Share menu, choose Add to Home Screen, then Add."}</li><li>{ko ? "홈 화면의 BTY 아이콘으로 열고 로그인하세요." : "Open BTY from its Home Screen icon and sign in."}</li><li>{ko ? "Me → Account의 BTY 알림에서 ‘이 기기 알림 켜기’를 선택하세요. 웹 알림은 iOS 16.4 이상에서 지원됩니다." : "In Me → Account → BTY notifications, choose Enable on this device. Web notifications require iOS 16.4 or later."}</li></ol>
      <p className="text-sm text-white/65">{ko ? "Teams 안의 웹 화면에서는 홈 화면 설치나 iPhone 알림 허용을 진행할 수 없습니다. Safari에서 시작하세요." : "Start in Safari. Home Screen installation and iPhone web notification permission aren't available inside the Teams tab."}</p>
    </section><a href={`/${ko ? "ko" : "en"}/app`} className="underline">{ko ? "BTY 열기" : "Open BTY"}</a>
  </div></main>;
}
