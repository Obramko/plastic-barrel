# nginx with the farm's server block built in, so the stack mounts no file from the host. A tool that
# deploys from its own copy of the repository, such as Portainer, could not mount one.
FROM nginx:stable-alpine
LABEL org.opencontainers.image.source="https://github.com/Obramko/plastic-barrel"
COPY plastic-barrel.conf /etc/nginx/conf.d/default.conf
