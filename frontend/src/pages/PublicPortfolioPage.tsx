import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Code2, ExternalLink } from 'lucide-react';
import { StoneHouseMark } from '../components/StoneHouseMark';
import { useTilt } from '../components/ui/pointerFx';
import {
  getOrderedShowcaseProjects,
  SHOWCASE_CATEGORY_LABEL,
  SHOWCASE_OWNER,
  type ShowcaseCategory,
  type ShowcaseProject,
} from '../data/showcaseProjects';
import './PublicPortfolioPage.css';

function ProjectCard({ project }: { project: ShowcaseProject }) {
  const linkProps = project.external
    ? { target: '_blank', rel: 'noreferrer' }
    : {};
  const tilt = useTilt();

  return (
    <article className="public-project-card ui-lift" {...tilt}>
      <a className="public-project-cover-link" href={project.href} {...linkProps}>
        {project.cover ? (
          <img
            className="public-project-cover"
            src={project.cover}
            alt={`${project.title} 封面`}
            loading="lazy"
          />
        ) : (
          <div className="public-project-cover-fallback">{project.title}</div>
        )}
      </a>

      <div className="public-project-body">
        <div className="public-project-meta">
          <span className="pill pill-accent">{SHOWCASE_CATEGORY_LABEL[project.category]}</span>
          <span className="tabular">{project.date}</span>
        </div>

        <h2 className="public-project-title">
          <a href={project.href} {...linkProps}>
            {project.title}
          </a>
        </h2>

        {project.subtitle && <p className="public-project-subtitle">{project.subtitle}</p>}

        <p className="public-project-summary">{project.summary}</p>

        {project.tags.length > 0 && (
          <div className="public-project-tags">
            {project.tags.map((tag) => (
              <span key={tag} className="pill">
                {tag}
              </span>
            ))}
          </div>
        )}

        <div className="public-project-actions">
          <a className="btn btn-primary btn-sm" href={project.href} {...linkProps}>
            <span>查看展示页</span>
            <ArrowUpRight size={15} />
          </a>
          {project.repoUrl && (
            <a
              className="btn btn-sm"
              href={project.repoUrl}
              target="_blank"
              rel="noreferrer"
            >
              <Code2 size={14} />
              <span>GitHub 源码</span>
            </a>
          )}
        </div>
      </div>
    </article>
  );
}

export const PublicPortfolioPage: React.FC = () => {
  const projects = useMemo(() => getOrderedShowcaseProjects(), []);
  const [category, setCategory] = useState<'all' | ShowcaseCategory>('all');

  useEffect(() => {
    const previous = document.title;
    document.title = `作品集 · ${SHOWCASE_OWNER.name}`;
    return () => {
      document.title = previous;
    };
  }, []);

  const availableCategories = useMemo(() => {
    const seen = new Set<ShowcaseCategory>();
    for (const project of projects) seen.add(project.category);
    return Array.from(seen);
  }, [projects]);

  const filtered = useMemo(
    () => (category === 'all' ? projects : projects.filter((p) => p.category === category)),
    [projects, category],
  );

  return (
    <div className="public-portfolio">
      <header className="public-portfolio-header">
        <div className="public-portfolio-wrap public-portfolio-nav">
          <a className="public-portfolio-brand" href="/projects">
            <StoneHouseMark size={24} />
            <strong>Stone House</strong>
            <span>/ 作品集</span>
          </a>

          <div className="public-portfolio-nav-links">
            <a className="btn btn-sm" href="/evals">
              <span>评测中心 (/evals)</span>
              <ArrowUpRight size={14} />
            </a>
            <a
              className="btn btn-sm"
              href={SHOWCASE_OWNER.githubUrl}
              target="_blank"
              rel="noreferrer"
            >
              <span>GitHub · {SHOWCASE_OWNER.name}</span>
              <ExternalLink size={14} />
            </a>
          </div>
        </div>
      </header>

      <main className="public-portfolio-main">
        <div className="public-portfolio-wrap">
          <section className="public-portfolio-hero">
            <p className="public-portfolio-kicker">{SHOWCASE_OWNER.tagline}</p>
            <h1>工程与实验作品集</h1>
            <p>{SHOWCASE_OWNER.bio}</p>
          </section>

          {availableCategories.length > 1 && (
            <div className="public-portfolio-filters" role="group" aria-label="按作品分类筛选">
              <button
                type="button"
                className={`filter-chip ${category === 'all' ? 'active-soft' : ''}`}
                aria-pressed={category === 'all'}
                onClick={() => setCategory('all')}
              >
                全部（{projects.length}）
              </button>
              {availableCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`filter-chip ${category === cat ? 'active' : ''}`}
                  aria-pressed={category === cat}
                  onClick={() => setCategory(cat)}
                >
                  {SHOWCASE_CATEGORY_LABEL[cat]}
                </button>
              ))}
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="card-subtle">当前分类下暂无公开作品。</div>
          ) : (
            <section className="public-portfolio-grid" aria-label="公开作品列表">
              {filtered.map((project) => (
                <ProjectCard key={project.slug} project={project} />
              ))}
            </section>
          )}
        </div>
      </main>

      <footer className="public-portfolio-footer">
        <div className="public-portfolio-wrap public-portfolio-footer-inner">
          <span>
            © {new Date().getFullYear()} {SHOWCASE_OWNER.name} · Stone House Portfolio
          </span>
          <a href={SHOWCASE_OWNER.githubUrl} target="_blank" rel="noreferrer">
            {SHOWCASE_OWNER.githubUrl}
          </a>
        </div>
      </footer>
    </div>
  );
};
