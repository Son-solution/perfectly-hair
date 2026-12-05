import { CommunicationPage } from "@/components/dashboard/communication/CommunicationPage";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminMessagesPage({ searchParams }: { searchParams: SP }) {
  return <CommunicationPage area="admin" searchParams={searchParams} />;
}
