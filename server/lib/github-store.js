// GitHub 内容存储：服务端使用 Token 通过 GitHub Contents API 读写仓库
const API = 'https://api.github.com';

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(base64) {
  const binary = atob(String(base64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function createGitHubStore(env) {
  const repo = env.GITHUB_REPO || 'ymrnablkm/ymrnablkm.github.io';
  const branch = env.GITHUB_BRANCH || 'main';
  const token = env.GITHUB_TOKEN;

  async function request(path, options = {}) {
    if (!token) {
      throw new Error('未配置 GITHUB_TOKEN，无法同步到 GitHub');
    }
    // GitHub 接口偶尔长时间无响应：超时主动中断，让前端能拿到明确错误并重试
    const signal = options.signal || AbortSignal.timeout(30_000);
    let response;
    try {
      response = await fetch(`${API}${path}`, {
        ...options,
        signal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'aether-yard-cms',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.headers || {}),
        },
      });
    } catch (error) {
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new Error('GitHub 接口响应超时，请稍后重试');
      }
      throw new Error(`GitHub 接口请求失败：${error.message}`);
    }
    return response;
  }

  async function getFile(path) {
    const response = await request(`/repos/${repo}/contents/${encodeURI(path)}?ref=${branch}`);
    if (response.status === 404) return null;
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`读取 ${path} 失败（${response.status}）：${detail.slice(0, 150)}`);
    }
    const data = await response.json();
    if (Array.isArray(data)) {
      return { list: data };
    }
    return { text: fromBase64(data.content), sha: data.sha, size: data.size };
  }

  // 一次性读取目录下所有文本文件（GraphQL），避免逐个文件请求触发 Workers 子请求上限
  async function getFilesText(dirPath) {
    const [owner, name] = repo.split('/');
    if (!owner || !name) return null;
    const query = `query ($owner: String!, $name: String!, $expr: String!) {
      repository(owner: $owner, name: $name) {
        object(expression: $expr) {
          ... on Tree {
            entries {
              name
              type
              oid
              object {
                ... on Blob {
                  text
                  byteSize
                }
              }
            }
          }
        }
      }
    }`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(`${API}/graphql`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'aether-yard-cms',
        },
        body: JSON.stringify({
          query,
          variables: { owner, name, expr: `${branch}:${dirPath}` },
        }),
      });
    } catch (error) {
      console.warn('[github] GraphQL 批量读取超时或失败，回退逐文件读取：', error.message);
      return null;
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      console.warn(`[github] GraphQL 批量读取失败（${response.status}），回退逐文件读取`);
      return null;
    }
    const payload = await response.json().catch(() => null);
    if (!payload || payload.errors) {
      console.warn('[github] GraphQL 批量读取返回错误，回退逐文件读取：', payload && payload.errors ? JSON.stringify(payload.errors).slice(0, 200) : '无响应');
      return null;
    }
    const tree = payload.data && payload.data.repository && payload.data.repository.object;
    if (!tree || !Array.isArray(tree.entries)) return [];
    return tree.entries
      .filter((entry) => entry.type === 'blob' && entry.object && typeof entry.object.text === 'string')
      .map((entry) => ({
        name: entry.name,
        sha: entry.oid,
        size: entry.object.byteSize || 0,
        text: entry.object.text,
      }));
  }

  async function getBase64(path) {
    const response = await request(`/repos/${repo}/contents/${encodeURI(path)}?ref=${branch}`);
    if (response.status === 404) return null;
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`读取 ${path} 失败（${response.status}）：${detail.slice(0, 150)}`);
    }
    const data = await response.json();
    if (Array.isArray(data)) return null;
    return { base64: String(data.content || '').replace(/\s/g, ''), sha: data.sha, size: data.size };
  }

  async function putBase64(path, base64, message, sha) {
    const body = {
      message: message || `更新 ${path}`,
      content: base64,
      branch,
    };
    if (sha) body.sha = sha;
    const response = await request(`/repos/${repo}/contents/${encodeURI(path)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = await response.text();
      if (response.status === 409) {
        throw new Error('文件已被其他操作修改，请刷新后重试（SHA 冲突）');
      }
      throw new Error(`保存 ${path} 失败（${response.status}）：${detail.slice(0, 150)}`);
    }
    const data = await response.json();
    return { sha: data.content?.sha, commit: data.commit?.sha };
  }

  async function putFile(path, text, message, sha) {
    return putBase64(path, toBase64(text), message, sha);
  }

  async function putBinary(path, base64, message, sha) {
    return putBase64(path, base64.replace(/\s/g, ''), message, sha);
  }

  async function deleteFile(path, message, sha) {
    let fileSha = sha;
    if (!fileSha) {
      const current = await getFile(path);
      fileSha = current?.sha;
    }
    if (!fileSha) return { deleted: false };
    const response = await request(`/repos/${repo}/contents/${encodeURI(path)}`, {
      method: 'DELETE',
      body: JSON.stringify({ message: message || `删除 ${path}`, sha: fileSha, branch }),
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`删除 ${path} 失败（${response.status}）：${detail.slice(0, 150)}`);
    }
    return { deleted: true };
  }

  async function listDir(path) {
    const response = await request(`/repos/${repo}/contents/${encodeURI(path)}?ref=${branch}`);
    if (response.status === 404) return [];
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`读取目录 ${path} 失败（${response.status}）：${detail.slice(0, 150)}`);
    }
    const data = await response.json();
    return Array.isArray(data)
      ? data.map((item) => ({ name: item.name, path: item.path, sha: item.sha, size: item.size, type: item.type }))
      : [];
  }

  async function listTree(prefix) {
    const response = await request(`/repos/${repo}/git/trees/${branch}?recursive=1`);
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`读取文件树失败（${response.status}）：${detail.slice(0, 150)}`);
    }
    const data = await response.json();
    return (data.tree || [])
      .filter((item) => item.type === 'blob' && item.path.startsWith(prefix))
      .map((item) => ({ name: item.path.split('/').pop(), path: item.path, sha: item.sha, size: item.size, type: 'file' }));
  }

  async function commits(path, limit = 20) {
    const response = await request(
      `/repos/${repo}/commits?path=${encodeURIComponent(path)}&sha=${branch}&per_page=${limit}`
    );
    if (!response.ok) return [];
    const data = await response.json();
    return (data || []).map((item) => ({
      sha: item.sha,
      message: item.commit?.message || '',
      date: item.commit?.author?.date || '',
      author: item.commit?.author?.name || '',
    }));
  }

  async function fileAtRef(path, ref) {
    const response = await request(`/repos/${repo}/contents/${encodeURI(path)}?ref=${ref}`);
    if (!response.ok) throw new Error(`读取历史版本失败（${response.status}）`);
    const data = await response.json();
    return fromBase64(data.content);
  }

  async function repoInfo() {
    const response = await request(`/repos/${repo}`);
    if (!response.ok) return null;
    const data = await response.json();
    return {
      fullName: data.full_name,
      private: data.private,
      defaultBranch: data.default_branch,
      pushedAt: data.pushed_at,
      htmlUrl: data.html_url,
    };
  }

  async function workflowRuns(limit = 5) {
    const response = await request(`/repos/${repo}/actions/runs?per_page=${limit}`);
    if (!response.ok) return { available: false, runs: [] };
    const data = await response.json();
    return {
      available: true,
      runs: (data.workflow_runs || []).map((run) => ({
        id: run.id,
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        url: run.html_url,
        headSha: run.head_sha,
      })),
    };
  }

  async function recentCommits(limit = 10) {
    const response = await request(`/repos/${repo}/commits?sha=${branch}&per_page=${limit}`);
    if (!response.ok) return [];
    const data = await response.json();
    return (data || []).map((item) => ({
      sha: item.sha,
      message: (item.commit?.message || '').split('\n')[0],
      date: item.commit?.author?.date || '',
      author: item.commit?.author?.name || '',
    }));
  }

  // 原子提交多个文件（备份恢复用）：一次 commit，失败不会留下半套内容
  async function commitFiles(files, message) {
    if (!files || files.length === 0) return { commit: null };
    const refResponse = await request(`/repos/${repo}/git/ref/heads/${branch}`);
    if (!refResponse.ok) {
      throw new Error(`读取分支失败（${refResponse.status}）`);
    }
    const refData = await refResponse.json();
    const headSha = refData.object.sha;

    const commitResponse = await request(`/repos/${repo}/git/commits/${headSha}`);
    if (!commitResponse.ok) {
      throw new Error(`读取提交失败（${commitResponse.status}）`);
    }
    const commitData = await commitResponse.json();

    const tree = [];
    for (const file of files) {
      const blobResponse = await request(`/repos/${repo}/git/blobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: file.base64, encoding: 'base64' }),
      });
      if (!blobResponse.ok) {
        const detail = await blobResponse.text();
        throw new Error(`写入 ${file.path} 失败（${blobResponse.status}）：${detail.slice(0, 150)}`);
      }
      const blob = await blobResponse.json();
      tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
    }

    const treeResponse = await request(`/repos/${repo}/git/trees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_tree: commitData.tree.sha, tree }),
    });
    if (!treeResponse.ok) {
      const detail = await treeResponse.text();
      throw new Error(`创建目录树失败（${treeResponse.status}）：${detail.slice(0, 150)}`);
    }
    const newTree = await treeResponse.json();

    const newCommitResponse = await request(`/repos/${repo}/git/commits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, tree: newTree.sha, parents: [headSha] }),
    });
    if (!newCommitResponse.ok) {
      const detail = await newCommitResponse.text();
      throw new Error(`创建提交失败（${newCommitResponse.status}）：${detail.slice(0, 150)}`);
    }
    const newCommit = await newCommitResponse.json();

    const updateResponse = await request(`/repos/${repo}/git/refs/heads/${branch}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: newCommit.sha, force: false }),
    });
    if (!updateResponse.ok) {
      const detail = await updateResponse.text();
      throw new Error(`更新分支失败（${updateResponse.status}）：${detail.slice(0, 150)}`);
    }

    return { commit: newCommit.sha };
  }

  return {
    kind: 'github',
    repo,
    branch,
    getFile,
    getFilesText,
    getBase64,
    putFile,
    putBinary,
    deleteFile,
    listDir,
    listTree,
    commitFiles,
    commits,
    fileAtRef,
    repoInfo,
    workflowRuns,
    recentCommits,
  };
}
