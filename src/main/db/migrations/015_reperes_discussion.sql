-- Repères rouges dans les discussions de l'assistant : une image encadrée par Mélanie est enregistrée comme
-- copie annotée. JSON { "<id de la copie annotée>": <id de l'image d'origine> } ; la retouche part de l'original.
ALTER TABLE chat_messages ADD COLUMN marks TEXT;
