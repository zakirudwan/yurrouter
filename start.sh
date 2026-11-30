docker stop yurrouter
docker rm yurrouter
docker build -t yurrouter .
docker run -d --name yurrouter -p 20128:20128 --env-file .env -v yurrouter-data:/app/data yurrouter