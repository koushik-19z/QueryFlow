// Data browser (F-005 browse, F-017 guided record update). Mounted by the shell at /data/*.
//   /data                     table list
//   /data/:schema/:table      rows + structure of one table, row drawer, gated insert / edit / delete
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { ConnectionGate } from "./shared";
import { TableDetail } from "./TableDetail";
import { TableList } from "./TableList";

function TableRoute() {
  const params = useParams();
  const location = useLocation();
  const schema = params.schema ?? "public";
  const table = params.table ?? "";
  const qualified = `${schema}.${table}`;
  // Remount on every navigation to a table so paging, filters and open dialogs never leak between tables.
  return <ConnectionGate>{(connectionId) => <TableDetail key={`${connectionId}:${qualified}:${location.key}`} connectionId={connectionId} qualified={qualified} />}</ConnectionGate>;
}

export default function DataBrowserPage() {
  return (
    <Routes>
      <Route index element={<ConnectionGate>{(connectionId) => <TableList key={connectionId} connectionId={connectionId} />}</ConnectionGate>} />
      <Route path=":schema/:table" element={<TableRoute />} />
      <Route path="*" element={<Navigate to="/data" replace />} />
    </Routes>
  );
}
