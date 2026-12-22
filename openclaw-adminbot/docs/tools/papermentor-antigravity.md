# PaperMentor on an Antigravity plan

The PaperMentor tab can run its reviews with Google's Antigravity CLI (`agy`), on one Google account's
plan (the lab's, here), instead of a paid model API. Antigravity reads the paper and PaperMentor's
guides and writes the comments; papermentor-pdf places them and builds the PDF as usual. The downloads
are the same.

Every full member and admin can use the tab, so their reviews all draw on the plan holder's quota, and
their drafts go to Google under the plan holder's account. Check that the plan's terms allow this.

## Set up

On the AdminBot host, as the user the service runs as:

1. Install bubblewrap and a private session bus, and check that bubblewrap runs as the service user:

   ```bash
   sudo apt-get install -y bubblewrap dbus-daemon
   bwrap --unshare-all --ro-bind / / true && echo ok
   ```

   Ubuntu 23.10 and later can refuse this (`setting up uid map: Permission denied`). Save the
   following as `/etc/apparmor.d/bwrap`, then run `sudo apparmor_parser -r /etc/apparmor.d/bwrap`:

   ```
   abi <abi/4.0>,
   include <tunables/global>
   profile bwrap /usr/bin/bwrap flags=(unconfined) {
     userns,
   }
   ```

2. Install `agy`, then sign it in once as the plan's holder, in the home folder reviews use:

   ```bash
   mkdir -p -m 700 ~/.local/share/jinesis-adminbot/antigravity
   HOME=~/.local/share/jinesis-adminbot/antigravity agy login
   HOME=~/.local/share/jinesis-adminbot/antigravity agy models
   ```

   The last command must list the model below. In Antigravity's settings, turn off data use for improvement.

3. In the service's env file:

   ```bash
   ADMINBOT_PAPERMENTOR_PROVIDER=antigravity
   # Optional; this is the default.
   ADMINBOT_PAPERMENTOR_MODEL=gemini-4-neon-high
   ```

4. Restart AdminBot and review a paper you do not mind sending.

To keep the tab to a single member instead, also set `ADMINBOT_PAPERMENTOR_MEMBER_ID=<member id>`.

To undo it, remove those lines and restart. `agy logout` with the same `HOME` signs the account out.

`ADMINBOT_ANTIGRAVITY_BIN` names `agy` when it is not on the service's `PATH`; `ADMINBOT_ANTIGRAVITY_HOME`
moves its home folder.

## What it can do

`agy` reads any file its user can, and a paper can carry instructions to it, so every run is inside
bubblewrap. It sees the system's programs under `/usr`, a few network files under `/etc`, the paper's
LaTeX sources, the guides and its own sign-in files. The service's env file, the database and other
reviews are not there. Running commands, writing files, opening web pages, MCP tools and reading the
sign-in files are all denied, and none of AdminBot's credentials are passed to it. Its home folder is
thrown away after each run, so no conversation or log is kept. If bubblewrap cannot start, the review
fails and nothing is sent; there is no unsandboxed fallback. `ADMINBOT_BWRAP_BIN` names `bwrap` when it
is not on the service's `PATH`.

The sandbox keeps the network, which `agy` needs to reach Google. It also gets an empty D-Bus session bus
of its own (`dbus-run-session`), because newer versions read the sign-in file only after a bus has said
there is no keyring. Do not mount the host's `/run/user/<uid>/bus` instead: it reaches the service
user's systemd, which can run programs outside the sandbox.

The existing limits apply: one review at a time across the lab, and
five a day per member.

Each paper's text goes to Google under the plan holder's account terms.
