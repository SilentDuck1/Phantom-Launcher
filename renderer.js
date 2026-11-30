const playButton = document.getElementById('play');
const signInButton = document.getElementById('signin');
const signOutButton = document.getElementById('signout');
const accountLabel = document.getElementById('account');
const offlineName = document.getElementById('offline-name');
const offlineButton = document.getElementById('play-offline');
const status = document.getElementById('status');

function showAccount(name) {
  if (name) {
    accountLabel.textContent = `Signed in as ${name}`;
    playButton.disabled = false;
    signInButton.hidden = true;
    signOutButton.hidden = false;
  } else {
    accountLabel.textContent = 'Not signed in';
    playButton.disabled = true;
    signInButton.hidden = false;
    signOutButton.hidden = true;
  }
}

window.phantom.onStatus((msg) => {
  status.textContent = msg;
});
window.phantom.onAccount((name) => showAccount(name));

signInButton.addEventListener('click', async () => {
  signInButton.disabled = true;
  status.textContent = 'Starting Microsoft sign-in...';
  await window.phantom.signIn();
  signInButton.disabled = false;
});

signOutButton.addEventListener('click', () => window.phantom.signOut());

playButton.addEventListener('click', async () => {
  playButton.disabled = true;
  status.textContent = 'Starting...';
  await window.phantom.play();
  playButton.disabled = false;
});

offlineButton.addEventListener('click', async () => {
  const name = offlineName.value.trim();
  offlineButton.disabled = true;
  status.textContent = 'Starting offline...';
  await window.phantom.playOffline(name);
  offlineButton.disabled = false;
});

window.phantom.getAccount().then(showAccount);
