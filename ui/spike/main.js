import { App } from '@modelcontextprotocol/ext-apps';

// UI du spike MCP Apps : JavaScript pur, SDK ext-apps embarqué par le bundle (aucun CDN).
const memberName = document.getElementById('member-name');
const button = document.getElementById('ping');
const result = document.getElementById('result');

function show(text, state) {
  result.textContent = text;
  result.dataset.state = state;
}

const app = new App({ name: 'prosperity-spike', version: '0.1.0' });

// Les gestionnaires sont enregistrés AVANT `connect` : un résultat d'outil qui arrive pendant la
// poignée de main ne doit pas être perdu.
app.ontoolresult = (params) => {
  const name = params.structuredContent?.member?.display_name;
  if (typeof name === 'string') {
    memberName.textContent = name;
  }
};

button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    const reply = await app.callServerTool({ name: 'spike_app_ping', arguments: {} });
    if (reply.isError === true) {
      show('Le serveur a refusé la vérification.', 'error');
      return;
    }
    const { member, at } = reply.structuredContent ?? {};
    memberName.textContent = member?.display_name ?? memberName.textContent;
    show(`Identité : ${member?.display_name ?? 'inconnue'}\nInstant serveur : ${at ?? 'inconnu'}`, 'ok');
  } catch (error) {
    show(`Erreur : ${error instanceof Error ? error.message : String(error)}`, 'error');
  } finally {
    button.disabled = false;
  }
});

try {
  await app.connect();
  button.disabled = false;
} catch (error) {
  show(`Connexion à l'hôte impossible : ${error instanceof Error ? error.message : String(error)}`, 'error');
}
