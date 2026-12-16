import InstallBty from "@/components/push/InstallBty";
export default async function InstallPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return <InstallBty locale={locale} />;
}
