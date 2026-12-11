import { element, tableRow } from "./ui.js?v=fc4b3209318c";
import { accessRequest, accessIdentity } from "./supabase-api.js?v=fc4b3209318c";

const labels = {
  login: "Entrada confirmada", login_failed: "Entrada recusada", logout: "Saída confirmada",
  data_read: "Consulta solicitada", update_token: "Cadastro do token alterado", rotate_token: "Token substituído",
  check_recorded: "Verificação registrada",
};
const tables = { mavis_meta: "Referências e manutenção", mavis_welds: "Histórico de soldas", mavis_curves: "Curvas dos sensores", mavis_maintenance: "Manutenção" };
const inputDate = value => {
  if (!value) return "";
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
};
const when = value => value ? new Date(value).toLocaleString("pt-BR") : "—";
function add(parent, tag, cls, text) {
  const node = element(tag, cls, text); parent.append(node); return node;
}
function field(parent, label, name, value, maxLength) {
  const wrap = add(parent, "label", null, label), input = add(wrap, "input");
  input.name = name; input.value = value || ""; input.maxLength = maxLength;
  return input;
}
function badge(identity) {
  const node = document.getElementById("access-identity");
  if (node) node.textContent = `${identity.label}${identity.responsible ? ` · ${identity.responsible}` : " · responsável ainda não definido"} · ${identity.permission === "admin" ? "Administrador" : "Consulta"}`;
}
export function mountAccessPanel(identity = accessIdentity()) {
  document.getElementById("access-panel")?.remove();
  document.getElementById("access-identity")?.remove();
  if (!identity) return;
  const who = element("p", "access-identity"); who.id = "access-identity";
  document.querySelector("#workspace .hero").before(who); badge(identity);
  const panel = element("details", "glass detailed access-panel"); panel.id = "access-panel";
  add(panel, "summary", null, "Acessos e rastreabilidade");
  add(panel, "p", "support", "Cada registro identifica o token utilizado. Entregue um token por pessoa para acompanhar quem acessou.");
  const message = add(panel, "p", "access-feedback"); message.setAttribute("role", "status");
  const controls = add(panel, "div", "access-controls");
  const filter = add(controls, "select"); filter.setAttribute("aria-label", "Filtrar histórico por token");
  filter.append(new Option(identity.permission === "admin" ? "Todos os tokens" : "Meu token", ""));
  if (identity.permission === "admin") for (let i = 1; i <= 5; i++) filter.append(new Option(`Acesso ${String(i).padStart(2, "0")}`, String(i)));
  const refresh = add(controls, "button", null, "Atualizar histórico"); refresh.type = "button";
  const info = add(panel, "p", "support", "Últimos 200 registros · horários locais · IP informado pelo servidor · navegador informado pelo dispositivo.");
  const scroll = add(panel, "div", "access-table-wrap");
  const table = add(scroll, "table", "scenario-table");
  const head = add(table, "thead"), heading = add(head, "tr");
  for (const name of ["Quando", "Token / responsável", "Atividade", "Origem", "Referência"]) add(heading, "th", null, name);
  const body = add(table, "tbody");
  let loaded = false;
  async function history() {
    refresh.disabled = true; message.textContent = "Carregando registros…";
    try {
      const data = await accessRequest(`history${filter.value ? `?slot=${filter.value}` : ""}`);
      if (!panel.isConnected) return;
      body.replaceChildren();
      for (const event of data.events) {
        const actor = event.details?.actor || {};
        const name = actor.label || event.label || "Token não reconhecido";
        const responsible = actor.responsible || event.responsible;
        const origin = element("span", null, event.ip_address || "IP não informado");
        add(origin, "small", null, event.user_agent || "Dispositivo não informado");
        let activity = labels[event.event] || "Atividade registrada";
        if (event.event === "data_read") activity += ` · ${tables[event.details.table] || "Dados do MAVIS"}`;
        if (event.details?.target_slot) activity += ` · acesso ${String(event.details.target_slot).padStart(2, "0")}`;
        const reference = element("span", "access-reference", event.id.slice(0, 8));
        reference.title = `Registro: ${event.id}\nSessão: ${event.session_id || "sem sessão confirmada"}\nUTC: ${event.occurred_at}`;
        const row = tableRow(when(event.occurred_at), `${name}${responsible ? ` · ${responsible}` : ""}`, activity, origin, reference);
        row.dataset.event = event.event;
        body.append(row);
      }
      message.textContent = data.events.length ? `${data.events.length} registros exibidos.` : "Nenhuma atividade neste filtro.";
    } catch (error) { message.textContent = error.message; }
    finally { refresh.disabled = false; }
  }
  refresh.addEventListener("click", history); filter.addEventListener("change", history);
  if (identity.permission === "admin") {
    const admin = add(panel, "details", "access-admin");
    add(admin, "summary", null, "Gerenciar os cinco tokens");
    const cards = add(admin, "div", "token-grid");
    async function tokens() {
      try {
        const data = await accessRequest("tokens");
        if (!panel.isConnected) return;
        cards.replaceChildren();
        for (const token of data.tokens) {
          const card = add(cards, "form", "token-card"); card.dataset.slot = token.slot;
          add(card, "h3", null, `${String(token.slot).padStart(2, "0")} · ${token.permission === "admin" ? "Administrador" : "Consulta"}`);
          const expired = token.expires_at && Date.parse(token.expires_at) <= Date.now();
          const status = add(card, "span", "token-state", !token.enabled ? "Bloqueado" : expired ? "Vencido" : "Ativo");
          status.dataset.tone = token.enabled && !expired ? "good" : "critical";
          const label = field(card, "Identificação", "label", token.label, 60); label.required = true;
          field(card, "Responsável", "responsible", token.responsible, 100);
          field(card, "Área / equipe", "team", token.team, 80);
          field(card, "Finalidade", "purpose", token.purpose, 160);
          const expiry = field(card, "Válido até (opcional)", "expires_at", inputDate(token.expires_at), 10); expiry.type = "date";
          const active = add(card, "label", "token-enabled", "Acesso ativo");
          const enabled = add(active, "input"); enabled.type = "checkbox"; enabled.name = "enabled"; enabled.checked = token.enabled;
          if (token.slot === 1) { enabled.disabled = true; expiry.disabled = true; }
          add(card, "p", "support", `${token.login_count} entradas · última: ${when(token.last_used_at)}`);
          add(card, "p", "support", `Criado: ${when(token.created_at)} · alterado: ${when(token.changed_at)}`);
          const feedback = add(card, "p", "access-feedback"); feedback.setAttribute("role", "status");
          const save = add(card, "button", "primary", "Salvar identificação"); save.type = "submit";
          const rotate = add(card, "details", "token-rotate");
          add(rotate, "summary", null, "Substituir token");
          add(rotate, "p", "support", "O token anterior para de funcionar e suas sessões são encerradas. Copie o novo token antes de sair.");
          const generate = add(rotate, "button", null, "Gerar novo token e encerrar sessões"); generate.type = "button";
          const output = add(rotate, "textarea"); output.readOnly = true; output.hidden = true; output.setAttribute("aria-label", "Novo token — copie e guarde");
          generate.addEventListener("click", async () => {
            generate.disabled = true;
            try {
              const result = await accessRequest("rotate", { slot: token.slot });
              output.hidden = false; output.value = result.token; output.select();
              enabled.checked = true;
              if (expiry.value && new Date(`${expiry.value}T23:59:59`).getTime() < Date.now()) expiry.value = "";
              status.textContent = "Ativo"; status.dataset.tone = "good";
              feedback.textContent = "Token substituído. Guarde o novo token agora; ele não será exibido novamente.";
              // O token administrador foi substituído: usa a nova credencial
              // para abrir uma sessão nova, mantendo o resultado visível.
              if (result.reauthenticate) {
                const { signInToken } = await import("./supabase-api.js?v=fc4b3209318c");
                await signInToken(result.token);
              }
            } catch (error) { feedback.textContent = error.message; generate.disabled = false; }
          });
          card.addEventListener("submit", async event => {
            event.preventDefault(); save.disabled = true;
            const form = new FormData(card);
            try {
              await accessRequest("update", {
                slot: token.slot, label: form.get("label"), responsible: form.get("responsible"), team: form.get("team"), purpose: form.get("purpose"),
                enabled: token.slot === 1 || enabled.checked,
                expires_at: expiry.value ? new Date(`${expiry.value}T23:59:59`).toISOString() : null,
              });
              feedback.textContent = "Identificação salva e alteração registrada.";
              const overdue = expiry.value && new Date(`${expiry.value}T23:59:59`).getTime() < Date.now();
              status.textContent = !enabled.checked ? "Bloqueado" : overdue ? "Vencido" : "Ativo";
              status.dataset.tone = enabled.checked && !overdue ? "good" : "critical";
              if (token.slot === identity.slot) {
                identity = { ...identity, label: form.get("label"), responsible: form.get("responsible") }; badge(identity);
              }
            } catch (error) { feedback.textContent = error.message; }
            finally { save.disabled = false; }
          });
        }
      } catch (error) { message.textContent = error.message; }
    }
    admin.addEventListener("toggle", () => { if (admin.open && !cards.children.length) tokens(); });
  }
  panel.addEventListener("toggle", () => { if (panel.open && !loaded) { loaded = true; history(); } });
  document.querySelector(".page-footer").before(panel);
}
