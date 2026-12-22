# PaperMentor on one member's Google plan

The PaperMentor tab can run its reviews with Google's Antigravity CLI (`agy`), on the plan of the one member
who uses the tab, instead of a paid model API. Antigravity reads the paper and PaperMentor's guides and
writes the comments; papermentor-pdf places them and builds the PDF as usual. The downloads are the same.

This is for the holder of the Google plan and nobody else. Google does not allow a plan to be shared, so the
service refuses every other member, admins included, and stays off if no member is named.

Turning it on takes the tab away from the rest of the lab, including the PDF reference check on it and
downloads of reviews they already ran. Papers still have a required PaperMentor review step whose reminders
point authors to the tab; those authors would need another way to do it.

## Set up

On the AdminBot host, as the user the service runs as:

1. Install `agy`, then sign it in once as the plan's holder, in the home folder reviews use:

   ```bash
   mkdir -p -m 700 ~/.local/share/jinesis-adminbot/antigravity
   HOME=~/.local/share/jinesis-adminbot/antigravity agy login
   HOME=~/.local/share/jinesis-adminbot/antigravity agy models
   ```

   The last command must list the model below. In Antigravity's settings, turn off data use for improvement.

2. In the service's env file:

   ```bash
   ADMINBOT_PAPERMENTOR_PROVIDER=antigravity
   ADMINBOT_PAPERMENTOR_MEMBER_ID=<the plan holder's member id>
   # Optional; this is the default.
   ADMINBOT_PAPERMENTOR_MODEL=gemini-4-neon-high
   ```

3. Restart AdminBot and review a paper you do not mind sending.

To undo it, remove those lines and restart. `agy logout` with the same `HOME` signs the account out.

`ADMINBOT_ANTIGRAVITY_BIN` names `agy` when it is not on the service's `PATH`; `ADMINBOT_ANTIGRAVITY_HOME`
moves its home folder.

## What it can do

`agy` runs in a folder holding only the paper's LaTeX sources and the guides. Running commands, writing
files, opening web pages and MCP tools are all denied, and none of AdminBot's credentials are passed to it.
The saved conversation is deleted after each review. The existing limits apply: one review at a time and
five a day.

The paper's text goes to Google under the plan holder's account terms.
